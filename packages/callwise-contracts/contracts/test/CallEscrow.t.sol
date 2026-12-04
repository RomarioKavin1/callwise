// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.sol";
import {MockAggregator} from "./MockAggregator.sol";
import {CallEscrow} from "../src/CallEscrow.sol";

contract Rejecter {
    receive() external payable {
        revert("no");
    }
}

/// Everything here is in TINYBAR (1e8 per HBAR): that is what msg.value and balances are inside Hedera's EVM.
abstract contract Fixture is Base {
    uint256 constant HBAR = 1e8; // tinybar
    uint256 constant FEE = HBAR / 10; // 0.1 HBAR listing fee
    uint256 constant MIN_BOND = (6 * HBAR) / 10; // 0.6 HBAR
    uint256 constant COVER = (8 * HBAR) / 10; // 0.8 HBAR
    uint256 constant BOND = (8 * HBAR) / 10; // 0.8 HBAR
    uint8 constant MAXB = 3;
    uint32 constant HOUR = 3600;
    uint256 constant FIRST = 1000;
    int256 constant P0 = 5_078_547; // HBAR/USD, 8 dp

    MockAggregator feed;
    CallEscrow esc;
    address market = address(uint160(uint256(keccak256("market"))));
    address seller = address(uint160(uint256(keccak256("seller"))));
    address seller2 = address(uint160(uint256(keccak256("seller2"))));
    address b1 = address(uint160(uint256(keccak256("buyer1"))));
    address b2 = address(uint160(uint256(keccak256("buyer2"))));
    address b3 = address(uint160(uint256(keccak256("buyer3"))));
    address rando = address(uint160(uint256(keccak256("rando"))));
    bytes32 constant SALT = keccak256("salt");
    /// The round in force when calls are posted in these tests: an hour-stale price. It must never be a start price.
    uint80 stale;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        feed = new MockAggregator();
        feed.push(P0 - 10, block.timestamp - 7200);
        stale = feed.push(P0 - 5000, block.timestamp - 3600);
        esc = new CallEscrow(address(feed), market, FEE, MIN_BOND);
        vm.deal(seller, 100 * HBAR);
        vm.deal(seller2, 100 * HBAR);
        vm.deal(market, 100 * HBAR);
    }

    // ------------------------------------------------------------ helpers

    function _post(address s, bool up, uint32 horizon, uint8 maxB) internal returns (uint256 id) {
        bytes32 cm = esc.commitOf(s, up, SALT);
        vm.prank(s);
        id = esc.postCall{value: BOND * maxB + FEE}(cm, horizon, COVER, BOND, maxB);
    }

    function _post(bool up) internal returns (uint256) {
        return _post(seller, up, HOUR, MAXB);
    }

    function _cover(uint256 id, address b) internal {
        vm.prank(market);
        esc.cover{value: COVER}(id, b);
    }

    function _posted(uint256 id) internal view returns (uint256) {
        return esc.getCall(id).postedAt;
    }

    function _expiry(uint256 id) internal view returns (uint256) {
        return esc.getCall(id).expiry;
    }

    /// The feed prints `startP` 60 s after posting (the start round) and `endP` 30 s before expiry (the end round,
    /// the price in force at expiry). Then time moves to 1 s past expiry.
    function _rounds(uint256 id, int256 startP, int256 endP) internal returns (uint80 s, uint80 e) {
        s = feed.push(startP, _posted(id) + 60);
        e = feed.push(endP, _expiry(id) - 30);
        vm.warp(_expiry(id) + 1);
    }

    function _outcome(uint256 id) internal view returns (uint256) {
        return uint256(esc.getCall(id).outcome);
    }

    function _stats(address s) internal view returns (uint256[7] memory r) {
        (r[0], r[1], r[2], r[3], r[4], r[5], r[6]) = esc.sellerStats(s);
    }

    uint256 constant OPEN = 0;
    uint256 constant HIT = 1;
    uint256 constant MISS = 2;
    uint256 constant VOID = 3;
}

contract CallEscrowTest is Fixture {
    // ------------------------------------------------------------ posting

    function test_post_storesPostedAtOnlyAndCreditsListingFee() public {
        uint256 id = _post(true);
        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(esc.callCount(), 1, "count");
        assertEq(c.seller, seller, "seller");
        assertEq(c.postedAt, block.timestamp, "postedAt");
        assertEq(c.expiry, block.timestamp + HOUR, "expiry");
        assertEq(c.buyDeadline, block.timestamp + 15 minutes, "buyDeadline");
        assertEq(c.revealDeadline, block.timestamp + HOUR + 30 minutes, "revealDeadline");
        assertEq(c.startPrice, 0, "no start price at posting");
        assertEq(c.startRound, 0, "no start round at posting");
        assertEq(_outcome(id), OPEN, "open");
        assertEq(esc.marketFees(), FEE, "listing fee credited to market");
        assertEq(address(esc).balance, 3 * BOND + FEE, "escrowed");
        assertEq(seller.balance, 100 * HBAR - 3 * BOND - FEE, "seller paid");
        assertEq(_stats(seller)[0], 1, "posted");
    }

    function test_post_minHorizonKeepsFullBuyWindow() public {
        uint256 id = _post(seller, true, 30 minutes, 2);
        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(c.buyDeadline, c.postedAt + 15 minutes, "15 min buy window");
        assertEq(c.expiry, c.postedAt + 30 minutes, "expiry");
    }

    function test_ids_startAt1000() public {
        assertEq(esc.FIRST_CALL_ID(), FIRST, "FIRST_CALL_ID");
        assertEq(esc.nextCallId(), FIRST, "next id before any call");
        assertEq(esc.callCount(), 0, "count");
        uint256 a = _post(true);
        uint256 b = _post(seller2, false, HOUR, 2);
        assertEq(a, FIRST, "first id");
        assertEq(b, FIRST + 1, "second id");
        assertEq(esc.callCount(), 2, "count");
        assertEq(esc.nextCallId(), FIRST + 2, "next id");
        assertEq(esc.getCall(b).seller, seller2, "id maps to its call");
        // no v1-style id (0..999) and no id past the end resolves
        vm.expectRevert(CallEscrow.UnknownCall.selector);
        esc.getCall(0);
        vm.expectRevert(CallEscrow.UnknownCall.selector);
        esc.getCall(999);
        vm.expectRevert(CallEscrow.UnknownCall.selector);
        esc.getCall(FIRST + 2);
    }

    // ------------------------------------------------------------ outcomes + exact payouts

    function test_hit_up_paysSellerCoversAndBond() public {
        uint256 id = _post(true);
        _cover(id, b1);
        _cover(id, b2);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 1);
        esc.reveal(id, true, SALT);
        uint256 sBefore = seller.balance;

        vm.prank(rando);
        esc.settle(id, s, e);

        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(uint256(c.outcome), HIT, "HIT");
        assertEq(c.startRound, s, "startRound");
        assertEq(c.startPrice, P0, "startPrice is the first round after posting, not the stale one");
        assertEq(c.endRound, e, "endRound");
        assertEq(c.endPrice, P0 + 1, "endPrice");
        // 3 x 0.8 bond back + 2 x 0.8 covers = 4.0 HBAR
        assertEq(seller.balance - sBefore, 4 * HBAR, "seller paid 4.0");
        assertEq(b1.balance, 0, "b1 nothing");
        assertEq(b2.balance, 0, "b2 nothing");
        assertEq(address(esc).balance, FEE, "only market fee left");
        uint256[7] memory st = _stats(seller);
        assertEq(st[1], 1, "hits");
        assertEq(st[5], 2 * COVER, "earned 1.6");
        assertEq(st[6], 0, "slashed");
    }

    function test_hit_down() public {
        uint256 id = _post(false);
        _cover(id, b1);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 - 1);
        esc.reveal(id, false, SALT);
        uint256 sBefore = seller.balance;
        esc.settle(id, s, e);
        assertEq(_outcome(id), HIT, "HIT");
        assertEq(seller.balance - sBefore, 3 * BOND + COVER, "seller paid 3.2");
    }

    function test_miss_paysBuyersCoverPlusBond_unsoldBondToSeller() public {
        uint256 id = _post(true);
        _cover(id, b1);
        _cover(id, b2);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 - 1);
        esc.reveal(id, true, SALT);
        uint256 sBefore = seller.balance;

        esc.settle(id, s, e);

        assertEq(_outcome(id), MISS, "MISS");
        assertEq(b1.balance, 16 * HBAR / 10, "b1 gets 1.6");
        assertEq(b2.balance, 16 * HBAR / 10, "b2 gets 1.6");
        assertEq(seller.balance - sBefore, BOND, "unsold 0.8 back");
        assertEq(address(esc).balance, FEE, "only market fee left");
        uint256[7] memory st = _stats(seller);
        assertEq(st[2], 1, "misses");
        assertEq(st[4], 0, "unrevealed");
        assertEq(st[6], 2 * BOND, "slashed 1.6");
    }

    function test_miss_fullCall_sellerGetsNothing() public {
        uint256 id = _post(false);
        _cover(id, b1);
        _cover(id, b2);
        _cover(id, b3);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 5);
        esc.reveal(id, false, SALT);
        uint256 sBefore = seller.balance;
        esc.settle(id, s, e);
        assertEq(seller.balance, sBefore, "seller nothing");
        assertEq(b3.balance, COVER + BOND, "b3 gets 1.6");
    }

    function test_void_equalPrices_refundsBothWays() public {
        uint256 id = _post(true);
        _cover(id, b1);
        _cover(id, b2);
        (uint80 s, uint80 e) = _rounds(id, P0, P0);
        esc.reveal(id, true, SALT);
        uint256 sBefore = seller.balance;
        esc.settle(id, s, e);
        assertEq(_outcome(id), VOID, "VOID");
        assertEq(b1.balance, COVER, "b1 refunded 0.8");
        assertEq(b2.balance, COVER, "b2 refunded 0.8");
        assertEq(seller.balance - sBefore, 3 * BOND, "bond back 2.4");
        uint256[7] memory st = _stats(seller);
        assertEq(st[3], 1, "voids");
        assertEq(st[1] + st[2], 0, "void not counted as hit/miss");
    }

    function test_missByNoReveal() public {
        uint256 id = _post(true);
        _cover(id, b1);
        // price went the seller's way, but it never revealed
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 100);

        vm.warp(_expiry(id) + 30 minutes - 1);
        vm.expectRevert(CallEscrow.NotYet.selector);
        esc.settle(id, s, e);

        vm.warp(_expiry(id) + 30 minutes);
        vm.expectRevert(CallEscrow.RevealClosed.selector);
        esc.reveal(id, true, SALT);

        uint256 sBefore = seller.balance;
        esc.settle(id, s, e); // the rounds are ignored: the price is irrelevant
        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(uint256(c.outcome), MISS, "MISS");
        assertEq(c.endRound, 0, "no end round");
        assertEq(c.startRound, 0, "no start round");
        assertEq(b1.balance, COVER + BOND, "b1 gets 1.6");
        assertEq(seller.balance - sBefore, 2 * BOND, "unsold 1.6 back");
        uint256[7] memory st = _stats(seller);
        assertEq(st[2], 1, "misses");
        assertEq(st[4], 1, "unrevealed");
    }

    function test_missByNoReveal_junkRoundsIgnored() public {
        uint256 id = _post(true);
        vm.warp(_expiry(id) + 30 minutes);
        esc.settle(id, 12345, 67890);
        assertEq(_outcome(id), MISS, "MISS");
        assertEq(seller.balance, 100 * HBAR - FEE, "all bond back, only fee lost");
    }

    function test_endRound_isLatestWhenNoUpdateSinceExpiry() public {
        uint256 id = _post(true);
        _cover(id, b1);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 7);
        vm.warp(_expiry(id) + 10);
        esc.reveal(id, true, SALT);
        assertEq(e, feed.latest(), "end round is the feed's latest");
        uint256 sBefore = seller.balance;
        esc.settle(id, s, e);
        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(uint256(c.outcome), HIT, "HIT");
        assertEq(c.endPrice, P0 + 7, "price in force");
        assertEq(seller.balance - sBefore, 3 * BOND + COVER, "3.2");
    }

    function test_noBuyers_hitReturnsBond_andCounts() public {
        uint256 id = _post(true);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 1);
        esc.reveal(id, true, SALT);
        esc.settle(id, s, e);
        assertEq(seller.balance, 100 * HBAR - FEE, "only fee lost");
        assertEq(_stats(seller)[1], 1, "a zero-buyer call still counts in the record");
    }

    // ------------------------------------------------------------ end proof: the price in force at expiry

    function test_end_roundExactlyAtExpiryIsInForce() public {
        uint256 id = _post(true);
        uint256 e = _expiry(id);
        uint80 s = feed.push(P0, _posted(id) + 60);
        uint80 before = feed.push(P0 + 1, e - 5);
        uint80 at = feed.push(P0 - 3, e); // updatedAt == expiry: in force at expiry
        uint80 later = feed.push(P0 + 9, e + 60);
        vm.warp(e + 120);
        esc.reveal(id, true, SALT);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.EndRoundAfterExpiry.selector, e + 60));
        esc.settle(id, s, later);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.NotLastRoundBeforeExpiry.selector, e));
        esc.settle(id, s, before);
        esc.settle(id, s, at);
        assertEq(_outcome(id), MISS, "MISS at the round in force");
        assertEq(esc.getCall(id).endPrice, P0 - 3, "end price");
    }

    function test_revert_EndRoundAfterExpiry() public {
        uint256 id = _post(true);
        (uint80 s,) = _rounds(id, P0, P0 + 1);
        uint80 after_ = feed.push(P0 + 50, _expiry(id) + 1);
        vm.warp(_expiry(id) + 5);
        esc.reveal(id, true, SALT);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.EndRoundAfterExpiry.selector, _expiry(id) + 1));
        esc.settle(id, s, after_);
    }

    function test_revert_NotLastRoundBeforeExpiry() public {
        uint256 id = _post(true);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 1);
        esc.reveal(id, true, SALT);
        // the start round is before expiry too, but it is not the last one before expiry
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.NotLastRoundBeforeExpiry.selector, _expiry(id) - 30));
        esc.settle(id, s, e - 1);
    }

    function test_revert_RoundMissing() public {
        uint256 id = _post(true);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 1);
        esc.reveal(id, true, SALT);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.RoundMissing.selector, e + 5));
        esc.settle(id, s, e + 5); // an empty round of this phase (zeros)
        uint80 noPhase = feed.id(9, 1);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.RoundMissing.selector, noPhase));
        esc.settle(id, s, noPhase); // a phase that does not exist (the feed reverts)
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.RoundMissing.selector, uint80(0)));
        esc.settle(id, s, 0);
    }

    function test_end_gapInsideLatestPhaseCannotBeProven() public {
        uint256 id = _post(true);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 1);
        feed.push(P0 + 2, _expiry(id) + 10);
        feed.push(P0 + 3, _expiry(id) + 20);
        feed.drop(e + 1); // the round after the end round vanished, and the end round is not the latest
        vm.warp(_expiry(id) + 30);
        esc.reveal(id, true, SALT);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.RoundMissing.selector, e + 1));
        esc.settle(id, s, e);
    }

    // ------------------------------------------------------------ start proof: the first round after posting

    function test_revert_StartRoundNotAfterPost() public {
        uint256 id = _post(true);
        (, uint80 e) = _rounds(id, P0, P0 + 1);
        esc.reveal(id, true, SALT);
        // the stale round in force at posting is not a start price
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.StartRoundNotAfterPost.selector, _posted(id) - 3600));
        esc.settle(id, stale, e);
    }

    function test_start_roundStampedAtPostTimeIsNotAfterPost() public {
        uint256 id = _post(true);
        uint80 same = feed.push(P0 + 400, _posted(id)); // same second as the post: not "after"
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 1);
        esc.reveal(id, true, SALT);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.StartRoundNotAfterPost.selector, _posted(id)));
        esc.settle(id, same, e);
        esc.settle(id, s, e);
        assertEq(esc.getCall(id).startPrice, P0, "start");
    }

    function test_revert_NotFirstRoundAfterPost() public {
        uint256 id = _post(true);
        uint80 first = feed.push(P0, _posted(id) + 60);
        uint80 second = feed.push(P0 - 500, _posted(id) + 900); // a lower, later round would turn a MISS into a HIT
        uint80 e = feed.push(P0 - 100, _expiry(id) - 30);
        vm.warp(_expiry(id) + 1);
        esc.reveal(id, true, SALT);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.NotFirstRoundAfterPost.selector, _posted(id) + 60));
        esc.settle(id, second, e);
        esc.settle(id, first, e);
        assertEq(_outcome(id), MISS, "MISS against the first round after posting");
    }

    function test_revert_StartRoundWrongPhase_startAfterEnd() public {
        uint256 id = _post(true);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 1);
        uint80 after_ = feed.push(P0 - 9, _expiry(id) + 1);
        vm.warp(_expiry(id) + 5);
        esc.reveal(id, true, SALT);
        vm.expectRevert(CallEscrow.StartRoundWrongPhase.selector);
        esc.settle(id, after_, e);
        vm.expectRevert(CallEscrow.StartRoundWrongPhase.selector);
        esc.settle(id, 0, e); // 0 is only accepted for a VOID with no round during the call
        esc.settle(id, s, e);
    }

    function test_oneRoundDuringCall_startIsEnd_void() public {
        uint256 id = _post(true);
        _cover(id, b1);
        uint80 only = feed.push(P0 + 300, _posted(id) + 600);
        vm.warp(_expiry(id) + 1);
        esc.reveal(id, true, SALT);
        esc.settle(id, only, only);
        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(uint256(c.outcome), VOID, "start == end -> VOID");
        assertEq(c.startRound, c.endRound, "same round");
        assertEq(b1.balance, COVER, "refunded");
    }

    // ------------------------------------------------------------ VOID: no round during the call

    function test_void_noRoundDuringCall_latestIsStale() public {
        uint256 id = _post(true);
        _cover(id, b1);
        vm.warp(_expiry(id) + 1);
        esc.reveal(id, true, SALT);
        uint256 sBefore = seller.balance;
        esc.settle(id, 0, stale); // startRoundId is ignored
        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(uint256(c.outcome), VOID, "VOID");
        assertEq(c.endRound, stale, "end round is the round in force (posted before the call)");
        assertEq(c.endPrice, P0 - 5000, "end price");
        assertEq(c.startRound, 0, "no start round");
        assertEq(c.startPrice, 0, "no start price");
        assertEq(b1.balance, COVER, "cover refunded");
        assertEq(seller.balance - sBefore, 3 * BOND, "bond back");
        assertEq(_stats(seller)[3], 1, "voids");
    }

    function test_void_noRoundDuringCall_firstRoundLandsAfterExpiry() public {
        uint256 id = _post(false);
        _cover(id, b1);
        uint80 late = feed.push(P0 - 9000, _expiry(id) + 40); // a big move, but after expiry
        vm.warp(_expiry(id) + 60);
        esc.reveal(id, false, SALT);
        // the late round is neither an end round nor a way to make this a HIT
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.EndRoundAfterExpiry.selector, _expiry(id) + 40));
        esc.settle(id, late, late);
        esc.settle(id, late, stale); // any startRoundId: ignored
        assertEq(_outcome(id), VOID, "VOID");
        assertEq(b1.balance, COVER, "cover refunded");
    }

    function test_void_roundAtPostTimeOnly() public {
        uint256 id = _post(true);
        uint80 same = feed.push(P0 + 77, _posted(id)); // stamped the second the call was posted
        vm.warp(_expiry(id) + 1);
        esc.reveal(id, true, SALT);
        esc.settle(id, 0, same);
        assertEq(_outcome(id), VOID, "no round strictly after posting -> VOID");
    }

    // ------------------------------------------------------------ phase boundaries

    /// The proxy moves to a new aggregator after expiry: the end round is the old phase's last round.
    function test_phase_newPhaseAfterExpiry_endIsLastRoundOfOldPhase() public {
        uint256 id = _post(true);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 2);
        uint80 p2 = feed.newPhase(P0 - 999, _expiry(id) + 100);
        assertEq(p2, feed.id(2, 1), "phase 2 round 1");
        vm.warp(_expiry(id) + 200);
        esc.reveal(id, true, SALT);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.EndRoundAfterExpiry.selector, _expiry(id) + 100));
        esc.settle(id, s, p2);
        esc.settle(id, s, e); // e + 1 does not exist in phase 1, and phase 2 began after expiry
        assertEq(_outcome(id), HIT, "HIT");
        assertEq(esc.getCall(id).endRound, e, "end round in phase 1");
    }

    /// The proxy moves to a new aggregator during the call: both rounds come from the new phase, and its round 1
    /// (no previous round) is the start. The old phase cannot be used for either.
    function test_phase_newPhaseDuringCall_bothRoundsFromNewPhase() public {
        uint256 id = _post(true);
        uint80 old = feed.push(P0 + 500, _posted(id) + 60); // phase 1, after posting
        uint80 s = feed.newPhase(P0, _posted(id) + 600);
        uint80 e = feed.push(P0 - 1, _expiry(id) - 30);
        vm.warp(_expiry(id) + 1);
        esc.reveal(id, true, SALT);
        // phase 1's last round is before expiry and has no next round, but phase 2 already had a round by expiry
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.EndRoundWrongPhase.selector, s));
        esc.settle(id, old, old);
        vm.expectRevert(CallEscrow.StartRoundWrongPhase.selector);
        esc.settle(id, old, e);
        esc.settle(id, s, e);
        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(uint256(c.outcome), MISS, "MISS: P0 -> P0 - 1 with an UP call");
        assertEq(c.startRound, feed.id(2, 1), "start is round 1 of phase 2");
        assertEq(c.endRound, feed.id(2, 2), "end");
    }

    /// The new aggregator already had history before the call: its rounds are walked like any other phase.
    function test_phase_newPhaseWithOlderHistory() public {
        uint256 id = _post(false);
        uint80 r1 = feed.newPhase(P0 + 40, _posted(id) - 100); // phase 2 round 1 predates the post
        uint80 s = feed.push(P0, _posted(id) + 60);
        uint80 e = feed.push(P0 - 7, _expiry(id) - 30);
        vm.warp(_expiry(id) + 1);
        esc.reveal(id, false, SALT);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.StartRoundNotAfterPost.selector, _posted(id) - 100));
        esc.settle(id, r1, e);
        esc.settle(id, s, e);
        assertEq(_outcome(id), HIT, "HIT");
    }

    /// A phase with no rounds between the end round's phase and the latest phase is skipped.
    function test_phase_skippedEmptyPhase() public {
        uint256 id = _post(true);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 2);
        feed.skipPhase(); // phase 2: never answered
        feed.newPhase(P0 - 999, _expiry(id) + 100); // phase 3
        vm.warp(_expiry(id) + 200);
        esc.reveal(id, true, SALT);
        esc.settle(id, s, e);
        assertEq(_outcome(id), HIT, "HIT");
    }

    /// No round during the call, and a new phase begins after expiry: VOID on the old phase's last round.
    function test_phase_voidAcrossBoundary() public {
        uint256 id = _post(true);
        feed.newPhase(P0 + 999, _expiry(id) + 100);
        vm.warp(_expiry(id) + 200);
        esc.reveal(id, true, SALT);
        esc.settle(id, 0, stale);
        assertEq(_outcome(id), VOID, "VOID");
    }

    /// Feeds that revert for a missing round (instead of returning zeros) prove the same things.
    function test_phase_missingRoundsThatRevert() public {
        feed.setRevertOnMissing(true);
        uint256 id = _post(true);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 2);
        feed.newPhase(P0 - 999, _expiry(id) + 100);
        vm.warp(_expiry(id) + 200);
        esc.reveal(id, true, SALT);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.RoundMissing.selector, e + 3));
        esc.settle(id, s, e + 3);
        esc.settle(id, s, e);
        assertEq(_outcome(id), HIT, "HIT");
    }

    // ------------------------------------------------------------ rejected paths

    function test_revert_BadValue_post() public {
        bytes32 cm = esc.commitOf(seller, true, SALT);
        vm.startPrank(seller);
        vm.expectRevert(CallEscrow.BadValue.selector);
        esc.postCall{value: BOND * 3}(cm, HOUR, COVER, BOND, 3); // listing fee missing
        vm.expectRevert(CallEscrow.BadValue.selector);
        esc.postCall{value: BOND * 3 + FEE + 1}(cm, HOUR, COVER, BOND, 3); // 1 tinybar too much
        vm.expectRevert(CallEscrow.BadValue.selector);
        esc.postCall{value: FEE}(cm, HOUR, COVER, BOND, 0); // maxBuyers 0
        vm.expectRevert(CallEscrow.BadValue.selector);
        esc.postCall{value: BOND * 6 + FEE}(cm, HOUR, COVER, BOND, 6); // maxBuyers > 5
        vm.expectRevert(CallEscrow.BadValue.selector);
        esc.postCall{value: FEE}(cm, HOUR, COVER, 0, 3); // no bond
        vm.expectRevert(CallEscrow.BadValue.selector);
        esc.postCall{value: BOND * 3 + FEE}(cm, HOUR, 0, BOND, 3); // no cover
        vm.expectRevert(CallEscrow.BadValue.selector);
        esc.postCall{value: BOND * 3 + FEE}(cm, 0, COVER, BOND, 3); // no horizon
        vm.stopPrank();
    }

    function test_revert_BadValue_constructor() public {
        vm.expectRevert(CallEscrow.BadValue.selector);
        new CallEscrow(address(feed), market, FEE, 0);
        vm.expectRevert(CallEscrow.BadValue.selector);
        new CallEscrow(address(0), market, FEE, MIN_BOND);
        vm.expectRevert(CallEscrow.BadValue.selector);
        new CallEscrow(address(feed), address(0), FEE, MIN_BOND);
    }

    function test_revert_BadValue_cover() public {
        uint256 id = _post(true);
        vm.startPrank(market);
        vm.expectRevert(CallEscrow.BadValue.selector);
        esc.cover{value: COVER - 1}(id, b1);
        vm.expectRevert(CallEscrow.BadValue.selector);
        esc.cover{value: COVER}(id, address(0));
        vm.stopPrank();
    }

    function test_revert_NotMarket() public {
        uint256 id = _post(true);
        vm.deal(b1, 10 * HBAR);
        vm.prank(b1);
        vm.expectRevert(CallEscrow.NotMarket.selector);
        esc.cover{value: COVER}(id, b1);
        vm.prank(seller);
        vm.expectRevert(CallEscrow.NotMarket.selector);
        esc.withdrawMarketFees();
    }

    function test_revert_BuyWindowClosed() public {
        uint256 id = _post(true);
        vm.warp(block.timestamp + 15 minutes);
        vm.prank(market);
        vm.expectRevert(CallEscrow.BuyWindowClosed.selector);
        esc.cover{value: COVER}(id, b1);
    }

    function test_revert_Full() public {
        uint256 id = _post(seller, true, HOUR, 2);
        _cover(id, b1);
        _cover(id, b2);
        vm.prank(market);
        vm.expectRevert(CallEscrow.Full.selector);
        esc.cover{value: COVER}(id, b3);
    }

    function test_revert_DuplicateBuyer() public {
        uint256 id = _post(true);
        _cover(id, b1);
        vm.prank(market);
        vm.expectRevert(CallEscrow.DuplicateBuyer.selector);
        esc.cover{value: COVER}(id, b1);
    }

    function test_revert_BadReveal() public {
        uint256 id = _post(true);
        // a commit bound to another seller does not open for this one
        bytes32 cm = esc.commitOf(seller, true, SALT);
        vm.prank(seller2);
        uint256 id2 = esc.postCall{value: 3 * BOND + FEE}(cm, HOUR, COVER, BOND, 3);
        vm.warp(_expiry(id));
        vm.expectRevert(CallEscrow.BadReveal.selector);
        esc.reveal(id, true, keccak256("wrong salt"));
        vm.expectRevert(CallEscrow.BadReveal.selector);
        esc.reveal(id, false, SALT); // wrong direction
        vm.expectRevert(CallEscrow.BadReveal.selector);
        esc.reveal(id2, true, SALT);
        esc.reveal(id, true, SALT);
        vm.expectRevert(CallEscrow.BadReveal.selector);
        esc.reveal(id, true, SALT); // twice
    }

    function test_revert_RevealClosed() public {
        uint256 id = _post(true);
        vm.warp(_expiry(id) + 30 minutes);
        vm.expectRevert(CallEscrow.RevealClosed.selector);
        esc.reveal(id, true, SALT);
    }

    function test_revert_NotYet_settle() public {
        uint256 id = _post(true);
        uint80 s = feed.push(P0, _posted(id) + 60);
        uint80 e = feed.push(P0 + 1, _expiry(id) - 30);
        vm.warp(_expiry(id) - 1);
        vm.expectRevert(CallEscrow.NotYet.selector);
        esc.settle(id, s, e); // not revealed and before the reveal deadline
        vm.warp(_expiry(id));
        esc.reveal(id, true, SALT);
        // revealed, but exactly at expiry: a round stamped `expiry` could still land in this second
        vm.expectRevert(CallEscrow.NotYet.selector);
        esc.settle(id, s, e);
        vm.warp(_expiry(id) + 1);
        esc.settle(id, s, e);
        // unrevealed: NotYet until the reveal deadline
        uint256 id2 = _post(false);
        vm.warp(_expiry(id2) + 30 minutes - 1);
        vm.expectRevert(CallEscrow.NotYet.selector);
        esc.settle(id2, 0, 0);
    }

    function test_revert_AlreadySettled() public {
        uint256 id = _post(true);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 + 1);
        esc.reveal(id, true, SALT);
        esc.settle(id, s, e);
        vm.expectRevert(CallEscrow.AlreadySettled.selector);
        esc.settle(id, s, e);
        vm.expectRevert(CallEscrow.AlreadySettled.selector);
        esc.reveal(id, true, SALT);
        vm.prank(market);
        vm.expectRevert(CallEscrow.AlreadySettled.selector);
        esc.cover{value: COVER}(id, b1);
    }

    function test_revert_UnknownCall() public {
        vm.expectRevert(CallEscrow.UnknownCall.selector);
        esc.getCall(FIRST);
        vm.expectRevert(CallEscrow.UnknownCall.selector);
        esc.reveal(FIRST + 7, true, SALT);
        vm.expectRevert(CallEscrow.UnknownCall.selector);
        esc.settle(7, 0, 0);
        vm.prank(market);
        vm.expectRevert(CallEscrow.UnknownCall.selector);
        esc.cover{value: COVER}(FIRST + 7, b1);
    }

    // ------------------------------------------------------------ market fees

    function test_withdrawMarketFees() public {
        uint256 id = _post(true);
        _post(seller2, false, HOUR, 2);
        _cover(id, b1);
        assertEq(esc.marketFees(), 2 * FEE, "two listing fees");
        uint256 mBefore = market.balance;
        vm.prank(market);
        esc.withdrawMarketFees();
        assertEq(market.balance - mBefore, 2 * FEE, "market got 0.2");
        assertEq(esc.marketFees(), 0, "reset");
        assertEq(address(esc).balance, 3 * BOND + 2 * BOND + COVER, "escrow untouched");
        // second withdraw is a no-op (0)
        vm.prank(market);
        esc.withdrawMarketFees();
        assertEq(market.balance - mBefore, 2 * FEE, "no double pay");
    }

    // ------------------------------------------------------------ seller stats over several calls

    function test_sellerStats_accumulate() public {
        uint256 a = _post(true); // HIT, 1 buyer
        uint256 b = _post(false); // MISS, 2 buyers
        uint256 c = _post(true); // stays open: a wrong end round is rejected
        uint256 d = _post(false); // unrevealed
        _cover(a, b1);
        _cover(b, b1);
        _cover(b, b2);
        (uint80 s, uint80 e) = _rounds(a, P0, P0 + 3); // all four share the same post time and expiry
        esc.reveal(a, true, SALT);
        esc.reveal(b, false, SALT);
        esc.reveal(c, true, SALT);
        esc.settle(a, s, e);
        esc.settle(b, s, e);
        uint80 later = feed.push(P0, block.timestamp);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.EndRoundAfterExpiry.selector, _expiry(c) + 1));
        esc.settle(c, s, later);
        vm.warp(_expiry(d) + 30 minutes);
        esc.settle(d, 0, 0);
        uint256[7] memory st = _stats(seller);
        assertEq(st[0], 4, "posted");
        assertEq(st[1], 1, "hits");
        assertEq(st[2], 2, "misses (incl. unrevealed)");
        assertEq(st[3], 0, "voids");
        assertEq(st[4], 1, "unrevealed");
        assertEq(st[5], COVER, "earned");
        assertEq(st[6], 2 * BOND, "slashed");
        assertEq(_stats(seller2)[0], 0, "other seller untouched");
    }

    // ------------------------------------------------------------ units: tinybar, not wei

    /// On Hedera the JSON-RPC relay divides `value` (weibar) by 1e10 before the EVM sees it, so the contract
    /// only ever sees tinybar. A call sized in 18-decimals wei (as on Ethereum) must not be accepted.
    function test_units_tinybarNotWei() public {
        bytes32 cm = esc.commitOf(seller, true, SALT);
        vm.deal(seller, 10 ether);
        vm.prank(seller);
        vm.expectRevert(CallEscrow.BadValue.selector);
        // bond/cover passed as 0.8e18 "wei" but value is tinybar-sized: mismatch
        esc.postCall{value: 3 * 0.8e8 + FEE}(cm, HOUR, 0.8e18, 0.8e18, 3);
        // the correct tinybar call: 0.8 HBAR = 80_000_000
        vm.prank(seller);
        uint256 id = esc.postCall{value: 3 * 80_000_000 + 10_000_000}(cm, HOUR, 80_000_000, 80_000_000, 3);
        assertEq(esc.getCall(id).bondPerBuyer, 80_000_000, "stored in tinybar");
        assertEq(address(esc).balance, 250_000_000, "2.5 HBAR in tinybar");
        assertEq(esc.minBond(), 60_000_000, "min bond 0.6 HBAR in tinybar");
    }

    /// The contract never divides, so payouts stay whole tinybars and the escrow drains to exactly the fees.
    function test_units_conservation() public {
        uint256 id = _post(true);
        _cover(id, b1);
        _cover(id, b2);
        _cover(id, b3);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 - 1);
        esc.reveal(id, true, SALT);
        esc.settle(id, s, e);
        assertEq(
            b1.balance + b2.balance + b3.balance + (seller.balance - (100 * HBAR - 3 * BOND - FEE)),
            3 * COVER + 3 * BOND,
            "all paid"
        );
        assertEq(address(esc).balance, esc.marketFees(), "only fees remain");
    }

    // ------------------------------------------------------------ failed push -> owed

    function test_rejectingBuyer_isOwedAndCanPull() public {
        Rejecter r = new Rejecter();
        uint256 id = _post(true);
        _cover(id, address(r));
        _cover(id, b1);
        (uint80 s, uint80 e) = _rounds(id, P0, P0 - 1);
        esc.reveal(id, true, SALT);
        esc.settle(id, s, e); // does not revert
        assertEq(esc.owed(address(r)), COVER + BOND, "owed");
        assertEq(b1.balance, COVER + BOND, "other buyer still paid");
        vm.prank(address(r));
        vm.expectRevert(CallEscrow.TransferFailed.selector);
        esc.withdrawOwed();
    }
}
