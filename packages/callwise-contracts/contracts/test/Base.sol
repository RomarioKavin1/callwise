// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Minimal cheatcode surface (no forge-std dependency).
interface Vm {
    function warp(uint256) external;
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function deal(address, uint256) external;
    function expectRevert(bytes calldata) external;
    function expectRevert(bytes4) external;
    function expectEmit(bool, bool, bool, bool) external;
    function label(address, string calldata) external;
}

contract Base {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function assertEq(uint256 a, uint256 b, string memory m) internal pure {
        if (a != b) revert(string.concat(m, ": ", _s(a), " != ", _s(b)));
    }

    function assertEq(int256 a, int256 b, string memory m) internal pure {
        if (a != b) revert(m);
    }

    function assertEq(address a, address b, string memory m) internal pure {
        if (a != b) revert(m);
    }

    function assertTrue(bool v, string memory m) internal pure {
        if (!v) revert(m);
    }

    function _s(uint256 v) private pure returns (string memory) {
        if (v == 0) return "0";
        bytes memory b;
        while (v != 0) {
            b = abi.encodePacked(bytes1(uint8(48 + (v % 10))), b);
            v /= 10;
        }
        return string(b);
    }
}
