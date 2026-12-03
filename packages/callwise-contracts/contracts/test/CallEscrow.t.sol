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
contract CallEscrowTest is Base {
    uint256 constant HBAR = 1e8; // tinybar
    uint256 constant FEE = HBAR / 10; // 0.1 HBAR listing fee
    uint256 constant COVER = (8 * HBAR) / 10; // 0.8 HBAR
    uint256 constant BOND = (8 * HBAR) / 10; // 0.8 HBAR
    uint8 constant MAXB = 3;
    uint32 constant HOUR = 3600;
    int256 constant P0 = 5_078_547; // HBAR/USD, 8 dp

    MockAggregator feed;
    CallEscrow esc;
    address market = address(uint160(uint256(keccak256("market"))));
    address seller = address(uint160(uint256(keccak256("seller"))));
    address seller2 = address(uint160(uint256(keccak256("seller2"))));
    address b1 = address(uint160(uint256(keccak256("buyer1"))));
    address b2 = address(uint160(uint256(keccak256("buyer2"))));
    address b3 = address(uint160(uint256(keccak256("buyer3"))));
    address b4 = address(uint160(uint256(keccak256("buyer4"))));
    address rando = address(uint160(uint256(keccak256("rando"))));
    bytes32 constant SALT = keccak256("salt");

    function setUp() public {
        vm.warp(1_800_000_000);
        feed = new MockAggregator();
        feed.push(P0 - 10, block.timestamp - 600);
        feed.push(P0, block.timestamp - 60); // start price in force at posting
        esc = new CallEscrow(address(feed), market, FEE);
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

    function _expiry(uint256 id) internal view returns (uint256) {
        return esc.getCall(id).expiry;
    }

    /// Feed prints `price` 30 s after expiry; returns that round (the first round >= expiry).
    function _roundAfterExpiry(uint256 id, int256 price) internal returns (uint80 rid) {
        rid = feed.push(price, _expiry(id) + 30);
        vm.warp(_expiry(id) + 31);
    }

    function _stats(address s) internal view returns (uint256[7] memory r) {
        (r[0], r[1], r[2], r[3], r[4], r[5], r[6]) = esc.sellerStats(s);
    }

    // ------------------------------------------------------------ posting

    function test_post_snapshotsAndCreditsListingFee() public {
        uint256 id = _post(true);
        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(id, 0, "id");
        assertEq(esc.callCount(), 1, "count");
        assertEq(c.seller, seller, "seller");
        assertEq(c.postedAt, block.timestamp, "postedAt");
        assertEq(c.expiry, block.timestamp + HOUR, "expiry");
        assertEq(c.buyDeadline, block.timestamp + 15 minutes, "buyDeadline");
        assertEq(c.revealDeadline, block.timestamp + HOUR + 30 minutes, "revealDeadline");
        assertEq(c.startPrice, P0, "startPrice");
        assertEq(c.startRound, feed.latest(), "startRound");
        assertEq(c.startRound >> 64, 1, "phase-encoded");
        assertEq(uint256(c.outcome), uint256(CallEscrow.Outcome.Open), "open");
        assertEq(esc.marketFees(), FEE, "listing fee credited to market");
        assertEq(address(esc).balance, 3 * BOND + FEE, "escrowed");
        assertEq(seller.balance, 100 * HBAR - 3 * BOND - FEE, "seller paid");
        assertEq(_stats(seller)[0], 1, "posted");
    }

    function test_post_shortHorizonCapsBuyWindow() public {
        uint256 id = _post(seller, true, 120, 2);
        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(c.buyDeadline, c.expiry, "buy window <= horizon");
    }

    // ------------------------------------------------------------ outcomes + exact payouts

    function test_hit_up_roundProof_paysSellerCoversAndBond() public {
        uint256 id = _post(true);
        _cover(id, b1);
        _cover(id, b2);
        esc.reveal(id, true, SALT);
        uint80 rid = _roundAfterExpiry(id, P0 + 1);
        uint256 sBefore = seller.balance;

        vm.prank(rando);
        esc.settle(id, rid);

        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(uint256(c.outcome), uint256(CallEscrow.Outcome.Hit), "HIT");
        assertEq(c.endRound, rid, "endRound");
        assertEq(c.endPrice, P0 + 1, "endPrice");
        // 3 x 0.8 bond back + 2 x 0.8 covers = 4.0 HBAR
        assertEq(seller.balance - sBefore, 4 * HBAR, "seller paid 4.0");
        assertEq(b1.balance, 0, "b1 nothing");
        assertEq(b2.balance, 0, "b2 nothing");
        assertEq(address(esc).balance, FEE, "only market fee left");
        uint256[7] memory s = _stats(seller);
        assertEq(s[1], 1, "hits");
        assertEq(s[5], 2 * COVER, "earned 1.6");
        assertEq(s[6], 0, "slashed");
    }

    function test_hit_down() public {
        uint256 id = _post(false);
        _cover(id, b1);
        esc.reveal(id, false, SALT);
        uint80 rid = _roundAfterExpiry(id, P0 - 1);
        uint256 sBefore = seller.balance;
        esc.settle(id, rid);
        assertEq(uint256(esc.getCall(id).outcome), uint256(CallEscrow.Outcome.Hit), "HIT");
        assertEq(seller.balance - sBefore, 3 * BOND + COVER, "seller paid 3.2");
    }

    function test_miss_paysBuyersCoverPlusBond_unsoldBondToSeller() public {
        uint256 id = _post(true);
        _cover(id, b1);
        _cover(id, b2);
        esc.reveal(id, true, SALT);
        uint80 rid = _roundAfterExpiry(id, P0 - 1);
        uint256 sBefore = seller.balance;

        esc.settle(id, rid);

        assertEq(uint256(esc.getCall(id).outcome), uint256(CallEscrow.Outcome.Miss), "MISS");
        assertEq(b1.balance, 16 * HBAR / 10, "b1 gets 1.6");
        assertEq(b2.balance, 16 * HBAR / 10, "b2 gets 1.6");
        assertEq(seller.balance - sBefore, BOND, "unsold 0.8 back");
        assertEq(address(esc).balance, FEE, "only market fee left");
        uint256[7] memory s = _stats(seller);
        assertEq(s[2], 1, "misses");
        assertEq(s[4], 0, "unrevealed");
        assertEq(s[6], 2 * BOND, "slashed 1.6");
    }

    function test_miss_fullCall_sellerGetsNothing() public {
        uint256 id = _post(false);
        _cover(id, b1);
        _cover(id, b2);
        _cover(id, b3);
        esc.reveal(id, false, SALT);
        uint80 rid = _roundAfterExpiry(id, P0 + 5);
        uint256 sBefore = seller.balance;
        esc.settle(id, rid);
        assertEq(seller.balance, sBefore, "seller nothing");
        assertEq(b3.balance, COVER + BOND, "b3 gets 1.6");
    }

    function test_void_refundsBothWays() public {
        uint256 id = _post(true);
        _cover(id, b1);
        _cover(id, b2);
        esc.reveal(id, true, SALT);
        uint80 rid = _roundAfterExpiry(id, P0);
        uint256 sBefore = seller.balance;
        esc.settle(id, rid);
        assertEq(uint256(esc.getCall(id).outcome), uint256(CallEscrow.Outcome.Void), "VOID");
        assertEq(b1.balance, COVER, "b1 refunded 0.8");
        assertEq(b2.balance, COVER, "b2 refunded 0.8");
        assertEq(seller.balance - sBefore, 3 * BOND, "bond back 2.4");
        uint256[7] memory s = _stats(seller);
        assertEq(s[3], 1, "voids");
        assertEq(s[1] + s[2], 0, "void not counted as hit/miss");
    }

    function test_missByNoReveal() public {
        uint256 id = _post(true);
        _cover(id, b1);
        // price went the seller's way, but it never revealed
        feed.push(P0 + 100, _expiry(id) + 10);

        vm.warp(_expiry(id) + 30 minutes - 1);
        vm.expectRevert(CallEscrow.NotYet.selector);
        esc.settleAtLatest(id);

        vm.warp(_expiry(id) + 30 minutes);
        vm.expectRevert(CallEscrow.RevealClosed.selector);
        esc.reveal(id, true, SALT);

        uint256 sBefore = seller.balance;
        esc.settleAtLatest(id); // works even though the feed updated after expiry: price is irrelevant
        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(uint256(c.outcome), uint256(CallEscrow.Outcome.Miss), "MISS");
        assertEq(c.endRound, 0, "no round");
        assertEq(b1.balance, COVER + BOND, "b1 gets 1.6");
        assertEq(seller.balance - sBefore, 2 * BOND, "unsold 1.6 back");
        uint256[7] memory s = _stats(seller);
        assertEq(s[2], 1, "misses");
        assertEq(s[4], 1, "unrevealed");
    }

    function test_missByNoReveal_viaSettle() public {
        uint256 id = _post(true);
        vm.warp(_expiry(id) + 30 minutes);
        esc.settle(id, 12345); // round ignored
        assertEq(uint256(esc.getCall(id).outcome), uint256(CallEscrow.Outcome.Miss), "MISS");
        assertEq(seller.balance, 100 * HBAR - FEE, "all bond back, only fee lost");
    }

    function test_settleAtLatest_noUpdateSinceExpiry() public {
        uint256 id = _post(true);
        _cover(id, b1);
        esc.reveal(id, true, SALT);
        feed.push(P0 + 7, block.timestamp + 100); // update before expiry
        vm.warp(_expiry(id) + 10);
        uint256 sBefore = seller.balance;
        esc.settleAtLatest(id);
        CallEscrow.Call memory c = esc.getCall(id);
        assertEq(uint256(c.outcome), uint256(CallEscrow.Outcome.Hit), "HIT");
        assertEq(c.endPrice, P0 + 7, "price in force");
        assertEq(c.endRound, feed.latest(), "latest round");
        assertEq(seller.balance - sBefore, 3 * BOND + COVER, "3.2");
    }

    function test_noBuyers_hitReturnsBond() public {
        uint256 id = _post(true);
        esc.reveal(id, true, SALT);
        uint80 rid = _roundAfterExpiry(id, P0 + 1);
        esc.settle(id, rid);
        assertEq(seller.balance, 100 * HBAR - FEE, "only fee lost");
    }

    // ------------------------------------------------------------ phase-encoded rounds

    function test_settle_walksBackOverPreExpiryRounds() public {
        uint256 id = _post(true);
        esc.reveal(id, true, SALT);
        uint256 e = _expiry(id);
        feed.push(P0 + 1, e - 5);
        uint80 first = feed.push(P0 - 3, e);
        uint80 second = feed.push(P0 + 9, e + 60);
        vm.warp(e + 120);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.NotFirstRound.selector, e));
        esc.settle(id, second);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.RoundTooEarly.selector, e - 5));
        esc.settle(id, first - 1);
        esc.settle(id, first); // updatedAt == expiry counts
        assertEq(uint256(esc.getCall(id).outcome), uint256(CallEscrow.Outcome.Miss), "MISS at first round");
    }

    function test_settle_firstRoundOfNewPhase() public {
        uint256 id = _post(true);
        esc.reveal(id, true, SALT);
        uint80 rid = feed.newPhase(P0 + 2, _expiry(id) + 30);
        assertEq(rid, feed.id(2, 1), "phase 2 round 1");
        vm.warp(_expiry(id) + 31);
        esc.settle(id, rid);
        assertEq(uint256(esc.getCall(id).outcome), uint256(CallEscrow.Outcome.Hit), "HIT");
    }

    function test_settle_roundOneOfStartPhaseRejected() public {
        uint256 id = _post(true);
        esc.reveal(id, true, SALT);
        vm.warp(_expiry(id) + 1);
        uint80 r1 = feed.id(1, 1);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.RoundTooEarly.selector, block.timestamp - 1 - HOUR - 600));
        esc.settle(id, r1);
    }

    // ------------------------------------------------------------ rejected paths (spec error list)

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
        vm.expectRevert(CallEscrow.BadReveal.selector);
        esc.reveal(id, true, keccak256("wrong salt"));
        vm.expectRevert(CallEscrow.BadReveal.selector);
        esc.reveal(id, false, SALT); // wrong direction
        // a commit bound to another seller does not open for this one
        bytes32 cm = esc.commitOf(seller, true, SALT);
        vm.prank(seller2);
        uint256 id2 = esc.postCall{value: 3 * BOND + FEE}(cm, HOUR, COVER, BOND, 3);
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

    function test_revert_NotYet() public {
        uint256 id = _post(true);
        esc.reveal(id, true, SALT);
        uint80 rid = feed.latest();
        vm.warp(_expiry(id) - 1);
        vm.expectRevert(CallEscrow.NotYet.selector);
        esc.settle(id, rid);
        vm.expectRevert(CallEscrow.NotYet.selector);
        esc.settleAtLatest(id);
        // unrevealed: NotYet until the reveal deadline
        uint256 id2 = _post(false);
        vm.warp(_expiry(id2) + 1);
        vm.expectRevert(CallEscrow.NotYet.selector);
        esc.settleAtLatest(id2);
    }

    function test_revert_RoundTooEarly() public {
        uint256 id = _post(true);
        esc.reveal(id, true, SALT);
        (,,, uint256 updatedAt,) = feed.latestRoundData();
        uint80 rid = feed.latest();
        vm.warp(_expiry(id) + 10);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.RoundTooEarly.selector, updatedAt));
        esc.settle(id, rid);
    }

    function test_revert_NotFirstRound() public {
        uint256 id = _post(true);
        esc.reveal(id, true, SALT);
        feed.push(P0 + 1, _expiry(id) + 5);
        uint80 r2 = feed.push(P0 + 2, _expiry(id) + 50);
        vm.warp(_expiry(id) + 60);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.NotFirstRound.selector, _expiry(id) + 5));
        esc.settle(id, r2);
    }

    function test_revert_UseRoundProof() public {
        uint256 id = _post(true);
        esc.reveal(id, true, SALT);
        _roundAfterExpiry(id, P0 + 1);
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.UseRoundProof.selector, _expiry(id) + 30));
        esc.settleAtLatest(id);
    }

    function test_revert_AlreadySettled() public {
        uint256 id = _post(seller, true, 120, 3);
        esc.reveal(id, true, SALT);
        uint80 rid = _roundAfterExpiry(id, P0 + 1);
        esc.settle(id, rid);
        vm.expectRevert(CallEscrow.AlreadySettled.selector);
        esc.settle(id, rid);
        vm.expectRevert(CallEscrow.AlreadySettled.selector);
        esc.settleAtLatest(id);
        vm.expectRevert(CallEscrow.AlreadySettled.selector);
        esc.reveal(id, true, SALT);
        vm.prank(market);
        vm.expectRevert(CallEscrow.AlreadySettled.selector);
        esc.cover{value: COVER}(id, b1);
    }

    function test_revert_UnknownCall() public {
        vm.expectRevert(CallEscrow.UnknownCall.selector);
        esc.getCall(0);
        vm.expectRevert(CallEscrow.UnknownCall.selector);
        esc.reveal(7, true, SALT);
        vm.expectRevert(CallEscrow.UnknownCall.selector);
        esc.settleAtLatest(7);
        vm.prank(market);
        vm.expectRevert(CallEscrow.UnknownCall.selector);
        esc.cover{value: COVER}(7, b1);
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
        uint256 c = _post(true); // stays open: a non-first round is rejected
        uint256 d = _post(false); // unrevealed
        _cover(a, b1);
        _cover(b, b1);
        _cover(b, b2);
        esc.reveal(a, true, SALT);
        esc.reveal(b, false, SALT);
        esc.reveal(c, true, SALT);
        uint80 rid = _roundAfterExpiry(a, P0 + 3); // all four share the same expiry
        esc.settle(a, rid);
        esc.settle(b, rid);
        uint80 later = feed.push(P0, block.timestamp); // a later round is not the first after expiry
        vm.expectRevert(abi.encodeWithSelector(CallEscrow.NotFirstRound.selector, _expiry(c) + 30));
        esc.settle(c, later);
        vm.warp(_expiry(d) + 30 minutes);
        esc.settleAtLatest(d);
        uint256[7] memory s = _stats(seller);
        assertEq(s[0], 4, "posted");
        assertEq(s[1], 1, "hits");
        assertEq(s[2], 2, "misses (incl. unrevealed)");
        assertEq(s[3], 0, "voids");
        assertEq(s[4], 1, "unrevealed");
        assertEq(s[5], COVER, "earned");
        assertEq(s[6], 2 * BOND, "slashed");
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
    }

    /// The contract never divides, so payouts stay whole tinybars and the escrow drains to exactly the fees.
    function test_units_conservation() public {
        uint256 id = _post(true);
        _cover(id, b1);
        _cover(id, b2);
        _cover(id, b3);
        esc.reveal(id, true, SALT);
        uint80 rid = _roundAfterExpiry(id, P0 - 1);
        esc.settle(id, rid);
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
        esc.reveal(id, true, SALT);
        uint80 rid = _roundAfterExpiry(id, P0 - 1);
        esc.settle(id, rid); // does not revert
        assertEq(esc.owed(address(r)), COVER + BOND, "owed");
        assertEq(b1.balance, COVER + BOND, "other buyer still paid");
        vm.prank(address(r));
        vm.expectRevert(CallEscrow.TransferFailed.selector);
        esc.withdrawOwed();
    }
}
