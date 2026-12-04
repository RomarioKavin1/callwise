// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface AggregatorV3Interface {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
    function getRoundData(uint80 roundId) external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @title CallEscrow v2 (Callwise)
/// @notice A seller seals a call (HBAR/USD up or down over `horizon`) and bonds it. The market covers buyers
/// (it is paid off-chain by x402 and escrows each buyer's cover here). Chainlink settles:
///   HIT  -> seller gets the covers + the whole bond back.
///   MISS -> each buyer gets cover + bondPerBuyer; the unsold bond returns to the seller.
///   VOID -> everyone is refunded (end price == start price, or the feed printed no round during the call).
///   Not revealed by expiry + 30 min -> MISS.
///
/// The two prices of a call (v2: both are proven at settlement, neither is chosen by anyone's timing):
///   start = the FIRST Chainlink round with updatedAt >  postedAt   (unknown when the call is posted)
///   end   = the LAST  Chainlink round with updatedAt <= expiry     (the price in force at expiry)
/// If the end round is not after `postedAt`, no round landed during the call: VOID.
///
/// What changed from v1 (0.0.11720179), and why:
///   1. Payout pushes forward at most PAYOUT_GAS; a failed push is parked in `owed` (pull with withdrawOwed).
///      A receiver can no longer burn the settler's gas.
///   2. One settlement price (the price in force at expiry). v1 also accepted "the first round after expiry",
///      so a seller could pick between two prices by timing its reveal.
///   3. The start price is the first round AFTER posting, not the (possibly hour-old) round in force when posting.
///      A seller who sees spot has already moved away from a stale round has no free edge any more.
///   4. `reveal` only works from expiry on, so a buyer holding the salt cannot publish the direction while slots
///      are still on sale.
///   5. `horizon >= MIN_HORIZON` and `bondPerBuyer >= minBond`: a record cannot be farmed with dust calls.
///   6. Call ids start at FIRST_CALL_ID (1000), so they never collide with v1 ids.
///
/// @dev All amounts are in the EVM's native unit, which on Hedera is the TINYBAR (1e8 per HBAR). At the JSON-RPC
/// layer `value` is in weibar (1e18 per HBAR) and the relay divides by 1e10, so sub-tinybar values are truncated.
///
/// Round ids are the proxy's phase-encoded ids: (phase << 64) | aggregatorRound. Assumptions, all true of
/// Chainlink OCR aggregators behind an EACAggregatorProxy: within a phase `updatedAt` never decreases as the
/// aggregator round grows, aggregator rounds are numbered from 1, and a round that does not exist either reverts
/// or returns updatedAt == 0 (both are treated as "missing"). Phase rules are on `_proveEnd` and `_proveStart`.
contract CallEscrow {
    enum Outcome {
        Open,
        Hit,
        Miss,
        Void
    }

    struct Call {
        address seller;
        bytes32 commit;
        uint64 postedAt;
        uint64 buyDeadline;
        uint64 expiry;
        uint64 revealDeadline;
        uint32 horizon;
        uint8 maxBuyers;
        bool revealed;
        bool up;
        Outcome outcome;
        uint256 coverPerBuyer;
        uint256 bondPerBuyer;
        /// Set at settlement. 0 until then, and 0 for a VOID with no round during the call or a MISS by no reveal.
        uint80 startRound;
        int256 startPrice;
        /// Set at settlement. 0 until then, and 0 for a MISS by no reveal.
        uint80 endRound;
        int256 endPrice;
        address[] buyers;
    }

    struct Stats {
        uint256 posted;
        uint256 hits;
        uint256 misses; // includes `unrevealed`
        uint256 voids;
        uint256 unrevealed;
        uint256 earned; // covers received on HIT (tinybar)
        uint256 slashed; // bond paid out to buyers on MISS (tinybar)
    }

    uint256 public constant BUY_WINDOW = 15 minutes;
    uint256 public constant REVEAL_GRACE = 30 minutes;
    uint32 public constant MIN_HORIZON = 30 minutes;
    uint8 public constant MAX_BUYERS = 5;
    /// The first call id. v1 used 0..N, so v2 ids can never be mistaken for v1 ids.
    uint256 public constant FIRST_CALL_ID = 1000;
    /// Gas forwarded with each payout push. Enough for a plain account or a small `receive()`; anything hungrier
    /// is parked in `owed`. Worst case a settlement forwards (MAX_BUYERS + 1) * PAYOUT_GAS.
    uint256 public constant PAYOUT_GAS = 50_000;

    AggregatorV3Interface public immutable feed;
    address public immutable market;
    uint256 public immutable listingFee;
    /// The smallest bond per buyer slot a call may carry (tinybar).
    uint256 public immutable minBond;

    uint256 public marketFees;
    /// Payouts whose push failed (receiver rejected it or needed more than PAYOUT_GAS) are parked here.
    mapping(address => uint256) public owed;

    Call[] private calls;
    mapping(address => Stats) private stats;
    mapping(uint256 => mapping(address => bool)) public isBuyer;

    event Posted(
        uint256 indexed id,
        address indexed seller,
        bytes32 commit,
        uint32 horizon,
        uint64 postedAt,
        uint64 expiry,
        uint256 coverPerBuyer,
        uint256 bondPerBuyer,
        uint8 maxBuyers
    );
    event Covered(uint256 indexed id, address indexed buyer, uint256 amount);
    event Revealed(uint256 indexed id, bool up);
    event Settled(
        uint256 indexed id, Outcome outcome, uint80 startRound, int256 startPrice, uint80 endRound, int256 endPrice
    );
    event Paid(address indexed to, uint256 amount);
    event Owed(address indexed to, uint256 amount);
    event MarketFeesWithdrawn(address indexed to, uint256 amount);

    error BadValue();
    error NotMarket();
    error UnknownCall();
    error BuyWindowClosed();
    error Full();
    error DuplicateBuyer();
    error BadReveal();
    error RevealClosed();
    error NotYet();
    error AlreadySettled();
    error TransferFailed();
    /// The round does not exist on the feed (it reverted or returned updatedAt == 0).
    error RoundMissing(uint80 roundId);
    /// End proof: the round was updated after expiry.
    error EndRoundAfterExpiry(uint256 updatedAt);
    /// End proof: the next round was also updated at or before expiry, so this is not the price in force.
    error NotLastRoundBeforeExpiry(uint256 nextUpdatedAt);
    /// End proof: a later phase already had a round at or before expiry; the end round must come from it.
    error EndRoundWrongPhase(uint80 laterPhaseFirstRound);
    /// Start proof: the round was updated at or before posting.
    error StartRoundNotAfterPost(uint256 updatedAt);
    /// Start proof: the previous round was also updated after posting, so this is not the first.
    error NotFirstRoundAfterPost(uint256 prevUpdatedAt);
    /// Start proof: the start round must be in the end round's phase and not after it.
    error StartRoundWrongPhase();
    /// Not enough gas left to forward PAYOUT_GAS to a payout: send the settle tx with more gas.
    error GasTooLow();

    modifier onlyMarket() {
        if (msg.sender != market) revert NotMarket();
        _;
    }

    constructor(address feed_, address market_, uint256 listingFee_, uint256 minBond_) {
        if (feed_ == address(0) || market_ == address(0) || minBond_ == 0) revert BadValue();
        feed = AggregatorV3Interface(feed_);
        market = market_;
        listingFee = listingFee_;
        minBond = minBond_;
    }

    // ---------------------------------------------------------------- views

    function commitOf(address seller, bool up, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(seller, up, salt));
    }

    /// Number of calls posted. Their ids are FIRST_CALL_ID .. FIRST_CALL_ID + callCount() - 1.
    function callCount() external view returns (uint256) {
        return calls.length;
    }

    /// The id the next posted call will get (one past the last valid id).
    function nextCallId() external view returns (uint256) {
        return FIRST_CALL_ID + calls.length;
    }

    function getCall(uint256 id) external view returns (Call memory) {
        return _get(id);
    }

    function sellerStats(address seller)
        external
        view
        returns (
            uint256 posted,
            uint256 hits,
            uint256 misses,
            uint256 voids,
            uint256 unrevealed,
            uint256 earned,
            uint256 slashed
        )
    {
        Stats storage s = stats[seller];
        return (s.posted, s.hits, s.misses, s.voids, s.unrevealed, s.earned, s.slashed);
    }

    // ---------------------------------------------------------------- seller

    /// @param commit keccak256(abi.encode(seller, up, salt)), see commitOf.
    /// @param horizon seconds until expiry, at least MIN_HORIZON.
    /// @param bondPerBuyer at least `minBond`.
    /// @dev msg.value must equal bondPerBuyer * maxBuyers + listingFee (tinybar). Only `postedAt` is stored:
    /// the start price is the first feed round after it and is proven at settlement.
    function postCall(bytes32 commit, uint32 horizon, uint256 coverPerBuyer, uint256 bondPerBuyer, uint8 maxBuyers)
        external
        payable
        returns (uint256 id)
    {
        if (
            horizon < MIN_HORIZON || coverPerBuyer == 0 || bondPerBuyer < minBond || maxBuyers == 0
                || maxBuyers > MAX_BUYERS
        ) revert BadValue();
        if (msg.value != bondPerBuyer * maxBuyers + listingFee) revert BadValue();

        marketFees += listingFee;

        id = FIRST_CALL_ID + calls.length;
        Call storage c = calls.push();
        c.seller = msg.sender;
        c.commit = commit;
        uint64 now_ = uint64(block.timestamp);
        c.postedAt = now_;
        c.expiry = now_ + horizon;
        c.buyDeadline = now_ + uint64(BUY_WINDOW);
        c.revealDeadline = c.expiry + uint64(REVEAL_GRACE);
        c.horizon = horizon;
        c.maxBuyers = maxBuyers;
        c.coverPerBuyer = coverPerBuyer;
        c.bondPerBuyer = bondPerBuyer;
        stats[msg.sender].posted++;

        emit Posted(id, msg.sender, commit, horizon, now_, c.expiry, coverPerBuyer, bondPerBuyer, maxBuyers);
    }

    /// Anyone holding the salt may reveal, from expiry until expiry + REVEAL_GRACE. Never earlier: the direction
    /// stays sealed while the call is on sale and while it runs.
    function reveal(uint256 id, bool up, bytes32 salt) external {
        Call storage c = _get(id);
        if (c.outcome != Outcome.Open) revert AlreadySettled();
        if (block.timestamp < c.expiry) revert NotYet();
        if (block.timestamp >= c.revealDeadline) revert RevealClosed();
        if (c.revealed || commitOf(c.seller, up, salt) != c.commit) revert BadReveal();
        c.revealed = true;
        c.up = up;
        emit Revealed(id, up);
    }

    // ---------------------------------------------------------------- market

    /// The market escrows one buyer's cover (paid to it by x402) on that buyer's behalf.
    function cover(uint256 id, address buyer) external payable onlyMarket {
        Call storage c = _get(id);
        if (c.outcome != Outcome.Open) revert AlreadySettled();
        if (buyer == address(0) || msg.value != c.coverPerBuyer) revert BadValue();
        if (block.timestamp >= c.buyDeadline) revert BuyWindowClosed();
        if (c.buyers.length >= c.maxBuyers) revert Full();
        if (isBuyer[id][buyer]) revert DuplicateBuyer();
        isBuyer[id][buyer] = true;
        c.buyers.push(buyer);
        emit Covered(id, buyer, msg.value);
    }

    function withdrawMarketFees() external onlyMarket {
        uint256 amount = marketFees;
        marketFees = 0;
        (bool ok,) = payable(market).call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit MarketFeesWithdrawn(market, amount);
    }

    /// Pull a payout whose push failed. The caller pays for its own receiver here, so all gas is forwarded.
    function withdrawOwed() external {
        uint256 amount = owed[msg.sender];
        owed[msg.sender] = 0;
        (bool ok,) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Paid(msg.sender, amount);
    }

    // ---------------------------------------------------------------- settlement (anyone)

    /// Settle a call. Permissionless; the outcome does not depend on who calls it or when.
    ///   - Not revealed: only from the reveal deadline on, as a MISS (both round ids are ignored).
    ///   - Revealed: strictly after expiry. `endRoundId` must be the last round with updatedAt <= expiry.
    ///     If that round is not after `postedAt`, the call is VOID and `startRoundId` is ignored (pass 0).
    ///     Otherwise `startRoundId` must be the first round with updatedAt > postedAt:
    ///     end == start price -> VOID, else HIT or MISS by the revealed direction.
    function settle(uint256 id, uint80 startRoundId, uint80 endRoundId) external {
        Call storage c = _get(id);
        if (c.outcome != Outcome.Open) revert AlreadySettled();
        if (!c.revealed) {
            if (block.timestamp < c.revealDeadline) revert NotYet();
            stats[c.seller].unrevealed++;
            _pay(id, c, Outcome.Miss);
            return;
        }
        // Strictly after: a round stamped exactly `expiry` can still land in this second and would be the end round.
        if (block.timestamp <= c.expiry) revert NotYet();

        (int256 endPrice, uint256 endAt) = _proveEnd(c.expiry, endRoundId);
        c.endRound = endRoundId;
        c.endPrice = endPrice;
        if (endAt <= c.postedAt) {
            _pay(id, c, Outcome.Void); // no round during the call: nothing to compare
            return;
        }
        int256 startPrice = _proveStart(c.postedAt, startRoundId, endRoundId);
        c.startRound = startRoundId;
        c.startPrice = startPrice;
        Outcome o;
        if (endPrice == startPrice) o = Outcome.Void;
        else if ((endPrice > startPrice) == c.up) o = Outcome.Hit;
        else o = Outcome.Miss;
        _pay(id, c, o);
    }

    // ---------------------------------------------------------------- round proofs

    /// A round's answer and updatedAt; `ok` is false when the feed reverts or the round is empty.
    function _round(uint80 roundId) private view returns (bool ok, int256 answer, uint256 updatedAt) {
        try feed.getRoundData(roundId) returns (uint80, int256 a, uint256, uint256 u, uint80) {
            return (u != 0, a, u);
        } catch {
            return (false, 0, 0);
        }
    }

    /// Prove `endRoundId` is the price in force at `expiry`: the last round with updatedAt <= expiry.
    ///   - Its own updatedAt <= expiry.
    ///   - It is the feed's latest round, or the next round of its phase has updatedAt > expiry.
    ///   - Phase boundary: if it is in an older phase than the latest round, its next round may also be missing
    ///     (it was the last round of that phase), and every later phase must have begun after expiry: round 1 of
    ///     each has updatedAt > expiry (a skipped phase with no round 1 is fine; the latest phase must have one).
    /// So the end round comes from the newest phase that had a round at or before expiry. A missing next round
    /// inside the latest phase cannot be proven and reverts.
    function _proveEnd(uint256 expiry, uint80 endRoundId) private view returns (int256 price, uint256 updatedAt) {
        bool ok;
        (ok, price, updatedAt) = _round(endRoundId);
        if (!ok) revert RoundMissing(endRoundId);
        if (updatedAt > expiry) revert EndRoundAfterExpiry(updatedAt);

        (uint80 latestId,,,,) = feed.latestRoundData();
        if (endRoundId == latestId) return (price, updatedAt);

        uint256 phase = endRoundId >> 64;
        uint256 latestPhase = latestId >> 64;
        (bool nextOk,, uint256 nextAt) = _round(endRoundId + 1);
        if (nextOk) {
            if (nextAt <= expiry) revert NotLastRoundBeforeExpiry(nextAt);
        } else if (phase >= latestPhase) {
            revert RoundMissing(endRoundId + 1);
        }
        for (uint256 p = phase + 1; p <= latestPhase; ++p) {
            uint80 first = uint80((p << 64) | 1);
            (bool firstOk,, uint256 firstAt) = _round(first);
            if (firstOk) {
                if (firstAt <= expiry) revert EndRoundWrongPhase(first);
            } else if (p == latestPhase) {
                revert RoundMissing(first);
            }
        }
    }

    /// Prove `startRoundId` is the first round with updatedAt > postedAt, within the end round's phase.
    ///   - Its own updatedAt > postedAt.
    ///   - The previous round of its phase has updatedAt <= postedAt; aggregator round 1 has no previous round
    ///     and is accepted as the first (phase boundary: the end round's phase began after the call was posted).
    ///   - Same phase as the end round and not after it, so both prices come from one aggregator.
    function _proveStart(uint256 postedAt, uint80 startRoundId, uint80 endRoundId) private view returns (int256) {
        if (startRoundId >> 64 != endRoundId >> 64 || startRoundId > endRoundId) revert StartRoundWrongPhase();
        (bool ok, int256 price, uint256 updatedAt) = _round(startRoundId);
        if (!ok) revert RoundMissing(startRoundId);
        if (updatedAt <= postedAt) revert StartRoundNotAfterPost(updatedAt);
        if (uint64(startRoundId) > 1) {
            (bool prevOk,, uint256 prevAt) = _round(startRoundId - 1);
            if (!prevOk) revert RoundMissing(startRoundId - 1);
            if (prevAt > postedAt) revert NotFirstRoundAfterPost(prevAt);
        }
        return price;
    }

    // ---------------------------------------------------------------- internals

    function _get(uint256 id) private view returns (Call storage) {
        if (id < FIRST_CALL_ID || id - FIRST_CALL_ID >= calls.length) revert UnknownCall();
        return calls[id - FIRST_CALL_ID];
    }

    function _pay(uint256 id, Call storage c, Outcome o) private {
        c.outcome = o;
        emit Settled(id, o, c.startRound, c.startPrice, c.endRound, c.endPrice);

        Stats storage s = stats[c.seller];
        uint256 n = c.buyers.length;
        uint256 bond = c.bondPerBuyer * c.maxBuyers;
        uint256 toSeller;
        uint256 perBuyer;
        if (o == Outcome.Hit) {
            s.hits++;
            s.earned += c.coverPerBuyer * n;
            toSeller = bond + c.coverPerBuyer * n;
        } else if (o == Outcome.Miss) {
            s.misses++;
            s.slashed += c.bondPerBuyer * n;
            toSeller = c.bondPerBuyer * (c.maxBuyers - n);
            perBuyer = c.coverPerBuyer + c.bondPerBuyer;
        } else {
            s.voids++;
            toSeller = bond;
            perBuyer = c.coverPerBuyer;
        }
        if (perBuyer != 0) {
            for (uint256 i; i < n; ++i) {
                _send(c.buyers[i], perBuyer);
            }
        }
        if (toSeller != 0) _send(c.seller, toSeller);
    }

    /// Push with a gas cap; park the amount in `owed` if the receiver fails. The gas check stops a settler from
    /// starving the push on purpose (63/64 rule) to force honest receivers into `owed`.
    function _send(address to, uint256 amount) private {
        if (gasleft() < PAYOUT_GAS + PAYOUT_GAS / 63 + 20_000) revert GasTooLow();
        (bool ok,) = payable(to).call{value: amount, gas: PAYOUT_GAS}("");
        if (ok) {
            emit Paid(to, amount);
        } else {
            owed[to] += amount;
            emit Owed(to, amount);
        }
    }
}
