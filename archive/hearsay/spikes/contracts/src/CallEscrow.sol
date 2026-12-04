// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface AggregatorV3Interface {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
    function getRoundData(uint80 roundId) external view returns (uint80, int256, uint256, uint256, uint80);
}

/// Hedera HTS system contract (0x167), used only to let the contract associate a token to itself.
interface IHederaTokenService {
    function associateToken(address account, address token) external returns (int64 responseCode);
}

/// Spike: a seller commits to a hidden HBAR/USD call, posts a bond, a buyer pays, the seller reveals,
/// and anyone settles against the Chainlink round that was in force at (or first after) expiry.
/// All HBAR amounts inside the EVM are tinybars (1e8 per HBAR).
contract CallEscrow {
    AggregatorV3Interface public immutable feed;

    struct Call {
        address seller;
        address buyer;
        bytes32 commitHash;
        uint64 expiry;
        bool revealed;
        bool settled;
        bool up; // direction: true = price ends >= start * (1 + bps), false = ends <= start * (1 - bps)
        uint16 thresholdBps;
        uint256 bond; // tinybars
        uint256 payment; // tinybars
        int256 startPrice;
        uint80 startRound;
        int256 endPrice;
        uint80 endRound;
    }

    Call[] private calls;

    event Posted(uint256 indexed callId, address indexed seller, bytes32 commitHash, uint64 expiry, uint256 bond, int256 startPrice, uint80 startRound);
    event Bought(uint256 indexed callId, address indexed buyer, uint256 payment);
    event Revealed(uint256 indexed callId, bool up, uint16 thresholdBps);
    event Settled(uint256 indexed callId, uint80 endRound, int256 endPrice, bool sellerWon, address paidTo, uint256 amount);
    event Received(address indexed from, uint256 amount);

    error BadValue();
    error BadState();
    error BadCommit();
    error NotYet();
    error RoundTooEarly(uint256 updatedAt);
    error NotFirstRound(uint256 prevUpdatedAt);
    error FeedUpdatedAfterExpiry(uint256 latestUpdatedAt);

    constructor(address feed_) {
        feed = AggregatorV3Interface(feed_);
    }

    function commitOf(bool up, uint16 thresholdBps, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(up, thresholdBps, salt));
    }

    function post(bytes32 commitHash, uint64 expiry, uint256 bondWei) external payable returns (uint256 callId) {
        // bondWei is in the EVM's native unit (tinybars). msg.value must match exactly.
        if (msg.value != bondWei || bondWei == 0) revert BadValue();
        if (expiry <= block.timestamp) revert NotYet();
        (uint80 rid, int256 answer,,,) = feed.latestRoundData();
        callId = calls.length;
        Call storage c = calls.push();
        c.seller = msg.sender;
        c.commitHash = commitHash;
        c.expiry = expiry;
        c.bond = bondWei;
        c.startPrice = answer;
        c.startRound = rid;
        emit Posted(callId, msg.sender, commitHash, expiry, bondWei, answer, rid);
    }

    function buy(uint256 callId) external payable {
        Call storage c = calls[callId];
        if (c.buyer != address(0) || block.timestamp >= c.expiry) revert BadState();
        if (msg.value == 0) revert BadValue();
        c.buyer = msg.sender;
        c.payment = msg.value;
        emit Bought(callId, msg.sender, msg.value);
    }

    function reveal(uint256 callId, bool up, uint16 thresholdBps, bytes32 salt) external {
        Call storage c = calls[callId];
        if (c.revealed) revert BadState();
        if (commitOf(up, thresholdBps, salt) != c.commitHash) revert BadCommit();
        c.revealed = true;
        c.up = up;
        c.thresholdBps = thresholdBps;
        emit Revealed(callId, up, thresholdBps);
    }

    /// Settle on the first round whose updatedAt >= expiry. Proof of "first": round (roundId - 1)
    /// was updated before expiry. Round ids are phase-encoded (phase << 64 | aggregatorRound); the
    /// minus-one check is wrong only on the first round of a new phase (aggregatorRound == 1).
    function settle(uint256 callId, uint80 roundId) external {
        Call storage c = calls[callId];
        _ready(c);
        (, int256 answer,, uint256 updatedAt,) = feed.getRoundData(roundId);
        if (updatedAt < c.expiry) revert RoundTooEarly(updatedAt);
        (,,, uint256 prevUpdatedAt,) = feed.getRoundData(roundId - 1);
        if (prevUpdatedAt >= c.expiry) revert NotFirstRound(prevUpdatedAt);
        _payout(callId, c, roundId, answer);
    }

    /// No round yet after expiry: the latest round is the price in force at expiry. Only valid while
    /// the feed has not updated since expiry; once it has, settle(callId, roundId) must be used.
    function settleAtLatest(uint256 callId) external {
        Call storage c = calls[callId];
        _ready(c);
        (uint80 rid, int256 answer,, uint256 updatedAt,) = feed.latestRoundData();
        if (updatedAt >= c.expiry) revert FeedUpdatedAfterExpiry(updatedAt);
        _payout(callId, c, rid, answer);
    }

    function _ready(Call storage c) private view {
        if (c.settled || !c.revealed || c.buyer == address(0)) revert BadState();
        if (block.timestamp < c.expiry) revert NotYet();
    }

    function _payout(uint256 callId, Call storage c, uint80 rid, int256 endPrice) private {
        c.settled = true;
        c.endPrice = endPrice;
        c.endRound = rid;
        int256 bps = int256(uint256(c.thresholdBps));
        bool sellerWon = c.up
            ? endPrice * 10_000 >= c.startPrice * (10_000 + bps)
            : endPrice * 10_000 <= c.startPrice * (10_000 - bps);
        // Seller right: seller gets bond + payment. Seller wrong: buyer gets payment back + the bond.
        address to = sellerWon ? c.seller : c.buyer;
        uint256 amount = c.bond + c.payment;
        (bool ok,) = payable(to).call{value: amount}("");
        require(ok, "transfer failed");
        emit Settled(callId, rid, endPrice, sellerWon, to, amount);
    }

    /// Spike helper: does a HAPI CryptoTransfer / x402 payment to this contract run any code? (It should not.)
    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    /// Spike helper: let the contract associate an HTS token to itself (for USDC payTo tests).
    function associate(address token) external returns (int64) {
        return IHederaTokenService(address(0x167)).associateToken(address(this), token);
    }

    function getCall(uint256 callId) external view returns (Call memory) {
        return calls[callId];
    }

    function callsLength() external view returns (uint256) {
        return calls.length;
    }
}
