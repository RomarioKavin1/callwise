// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface AggregatorV3Interface {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
    function getRoundData(uint80 roundId) external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @title CallEscrow (Callwise)
/// @notice A seller seals a call (HBAR/USD up or down over `horizon`) and bonds it. The market covers buyers
/// (it is paid off-chain by x402 and escrows each buyer's cover here). Chainlink settles:
///   HIT  -> seller gets the covers + the whole bond back.
///   MISS -> each buyer gets cover + bondPerBuyer; the unsold bond returns to the seller.
///   VOID -> (end price == start price) everyone is refunded.
///   Not revealed by expiry + 30 min -> MISS.
/// @dev All amounts are in the EVM's native unit, which on Hedera is the TINYBAR (1e8 per HBAR). At the JSON-RPC
/// layer `value` is in weibar (1e18 per HBAR) and the relay divides by 1e10, so sub-tinybar values are truncated.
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
        uint80 startRound;
        int256 startPrice;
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
    uint8 public constant MAX_BUYERS = 5;

    AggregatorV3Interface public immutable feed;
    address public immutable market;
    uint256 public immutable listingFee;

    uint256 public marketFees;
    /// Payouts whose push failed (receiver rejected the transfer) are parked here and can be pulled.
    mapping(address => uint256) public owed;

    Call[] private calls;
    mapping(address => Stats) private stats;
    mapping(uint256 => mapping(address => bool)) public isBuyer;

    event Posted(
        uint256 indexed id,
        address indexed seller,
        bytes32 commit,
        uint32 horizon,
        uint64 expiry,
        uint256 coverPerBuyer,
        uint256 bondPerBuyer,
        uint8 maxBuyers,
        uint80 startRound,
        int256 startPrice
    );
    event Covered(uint256 indexed id, address indexed buyer, uint256 amount);
    event Revealed(uint256 indexed id, bool up);
    event Settled(uint256 indexed id, Outcome outcome, uint80 endRound, int256 endPrice);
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
    error RoundTooEarly(uint256 updatedAt);
    error NotFirstRound(uint256 prevUpdatedAt);
    error UseRoundProof(uint256 latestUpdatedAt);
    error AlreadySettled();
    error TransferFailed();

    modifier onlyMarket() {
        if (msg.sender != market) revert NotMarket();
        _;
    }

    constructor(address feed_, address market_, uint256 listingFee_) {
        feed = AggregatorV3Interface(feed_);
        market = market_;
        listingFee = listingFee_;
    }

    // ---------------------------------------------------------------- views

    function commitOf(address seller, bool up, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(seller, up, salt));
    }

    function callCount() external view returns (uint256) {
        return calls.length;
    }

    function getCall(uint256 id) external view returns (Call memory) {
        if (id >= calls.length) revert UnknownCall();
        return calls[id];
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
    /// @dev msg.value must equal bondPerBuyer * maxBuyers + listingFee (tinybar).
    function postCall(bytes32 commit, uint32 horizon, uint256 coverPerBuyer, uint256 bondPerBuyer, uint8 maxBuyers)
        external
        payable
        returns (uint256 id)
    {
        if (horizon == 0 || coverPerBuyer == 0 || bondPerBuyer == 0 || maxBuyers == 0 || maxBuyers > MAX_BUYERS) {
            revert BadValue();
        }
        if (msg.value != bondPerBuyer * maxBuyers + listingFee) revert BadValue();

        (uint80 rid, int256 answer,,,) = feed.latestRoundData();
        marketFees += listingFee;

        id = calls.length;
        Call storage c = calls.push();
        c.seller = msg.sender;
        c.commit = commit;
        uint64 now_ = uint64(block.timestamp);
        c.postedAt = now_;
        c.expiry = now_ + horizon;
        c.buyDeadline = now_ + uint64(horizon < BUY_WINDOW ? horizon : BUY_WINDOW);
        c.revealDeadline = c.expiry + uint64(REVEAL_GRACE);
        c.horizon = horizon;
        c.maxBuyers = maxBuyers;
        c.coverPerBuyer = coverPerBuyer;
        c.bondPerBuyer = bondPerBuyer;
        c.startRound = rid;
        c.startPrice = answer;
        stats[msg.sender].posted++;

        emit Posted(id, msg.sender, commit, horizon, c.expiry, coverPerBuyer, bondPerBuyer, maxBuyers, rid, answer);
    }

    /// Anyone holding the salt may reveal, until expiry + REVEAL_GRACE.
    function reveal(uint256 id, bool up, bytes32 salt) external {
        Call storage c = _get(id);
        if (c.outcome != Outcome.Open) revert AlreadySettled();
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

    /// Pull a payout whose push failed.
    function withdrawOwed() external {
        uint256 amount = owed[msg.sender];
        owed[msg.sender] = 0;
        (bool ok,) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Paid(msg.sender, amount);
    }

    // ---------------------------------------------------------------- settlement (anyone)

    /// Settle on the first Chainlink round with updatedAt >= expiry. Proof of "first": the previous round
    /// (phase-encoded id: phase << 64 | aggregatorRound) was updated before expiry.
    function settle(uint256 id, uint80 roundId) external {
        Call storage c = _get(id);
        if (_settleUnrevealed(id, c)) return;
        (, int256 answer,, uint256 updatedAt,) = feed.getRoundData(roundId);
        if (updatedAt < c.expiry) revert RoundTooEarly(updatedAt);
        if (uint64(roundId) > 1) {
            (,,, uint256 prevUpdatedAt,) = feed.getRoundData(roundId - 1);
            if (prevUpdatedAt >= c.expiry) revert NotFirstRound(prevUpdatedAt);
        } else if (roundId >> 64 <= c.startRound >> 64) {
            // aggregatorRound 0/1 of the phase the call started in cannot be after expiry
            revert NotFirstRound(0);
        }
        // else: first round of a phase that began after the call was posted -> accepted as the first round.
        _finish(id, c, roundId, answer);
    }

    /// No round since expiry: the latest round is the price in force at expiry.
    function settleAtLatest(uint256 id) external {
        Call storage c = _get(id);
        if (_settleUnrevealed(id, c)) return;
        (uint80 rid, int256 answer,, uint256 updatedAt,) = feed.latestRoundData();
        if (updatedAt >= c.expiry) revert UseRoundProof(updatedAt);
        _finish(id, c, rid, answer);
    }

    // ---------------------------------------------------------------- internals

    function _get(uint256 id) private view returns (Call storage) {
        if (id >= calls.length) revert UnknownCall();
        return calls[id];
    }

    /// Common checks; returns true if the call was settled as MISS for not being revealed in time.
    function _settleUnrevealed(uint256 id, Call storage c) private returns (bool) {
        if (c.outcome != Outcome.Open) revert AlreadySettled();
        if (block.timestamp < c.expiry) revert NotYet();
        if (c.revealed) return false;
        if (block.timestamp < c.revealDeadline) revert NotYet();
        stats[c.seller].unrevealed++;
        _pay(id, c, Outcome.Miss, 0, 0);
        return true;
    }

    function _finish(uint256 id, Call storage c, uint80 rid, int256 endPrice) private {
        Outcome o;
        if (endPrice == c.startPrice) o = Outcome.Void;
        else if ((endPrice > c.startPrice) == c.up) o = Outcome.Hit;
        else o = Outcome.Miss;
        _pay(id, c, o, rid, endPrice);
    }

    function _pay(uint256 id, Call storage c, Outcome o, uint80 rid, int256 endPrice) private {
        c.outcome = o;
        c.endRound = rid;
        c.endPrice = endPrice;
        emit Settled(id, o, rid, endPrice);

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

    function _send(address to, uint256 amount) private {
        (bool ok,) = payable(to).call{value: amount}("");
        if (ok) {
            emit Paid(to, amount);
        } else {
            owed[to] += amount;
            emit Owed(to, amount);
        }
    }
}
