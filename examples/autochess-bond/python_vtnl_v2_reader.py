"""
Zero-dependency Python reference decoder for Vertecs VTNL v2 (`Engine -> Bond -> DiT`).

Drop directly into RenderOS (`minimal_bond_v3/` / `MutableMem` / PyTorch DataLoader)
to decode binary condition frames produced by `@orbisloom/vertecs/neural`.
"""

from __future__ import annotations

import json
import struct
from dataclasses import dataclass
from typing import Any, Dict, List, Tuple

VTNL_MAGIC = 0x56544E4C  # 'VTNL'
VTNL_VERSION = 2

CODE_TO_ENCODING = ("rgba8", "rg16f", "r16f", "f32", "u16")

# Inverse constants matching `decodeEntityIdColor` in `@orbisloom/vertecs/neural/schema`
_MASK_24 = 0xFFFFFF
_INV_A = 0xB382C9
_INV_B = 0x28F905


def decode_entity_id_color(rgb24: int) -> int:
    """Exact inverse of Vertecs 24-bit bijective EntityId -> RGB encoder (0 = sky/void)."""
    c = rgb24 & _MASK_24
    if c == 0:
        return 0
    x = (c * _INV_B) & _MASK_24
    x ^= x >> 12
    x = (x * _INV_A) & _MASK_24
    return x


@dataclass(frozen=True)
class BondChannel:
    channel: str
    width: int
    height: int
    encoding: str
    data: memoryview


def decode_vtnl_v2(buf: bytes | bytearray | memoryview) -> Tuple[Dict[str, Any], Dict[str, BondChannel]]:
    """Decodes a VTNL v2 binary frame into `(packet_json_dict, channels_by_name)`."""
    mv = memoryview(buf)
    if len(mv) < 12:
        raise ValueError(f"VTNL v2 frame too short: {len(mv)} bytes")

    magic, version, channel_count, meta_len = struct.unpack_from("<IHHI", mv, 0)
    if magic != VTNL_MAGIC:
        raise ValueError(f"Invalid VTNL magic: 0x{magic:08x}")
    if version != VTNL_VERSION:
        raise ValueError(f"Expected VTNL v2, got version {version}")

    offset = 12
    if offset + meta_len > len(mv):
        raise ValueError("Truncated BondFramePacketV2 JSON header")

    packet: Dict[str, Any] = json.loads(bytes(mv[offset : offset + meta_len]).decode("utf-8"))
    offset += meta_len

    channels: Dict[str, BondChannel] = {}
    for _ in range(channel_count):
        if offset + 12 > len(mv):
            raise ValueError("Truncated VTNL v2 channel header")
        name_len, width, height, enc_code, _reserved, payload_len = struct.unpack_from("<HHHBB I", mv, offset)
        offset += 12
        if offset + name_len + payload_len > len(mv):
            raise ValueError("Truncated VTNL v2 channel payload")
        name = bytes(mv[offset : offset + name_len]).decode("utf-8")
        offset += name_len
        data = mv[offset : offset + payload_len]
        offset += payload_len
        encoding = CODE_TO_ENCODING[enc_code] if enc_code < len(CODE_TO_ENCODING) else "rgba8"
        channels[name] = BondChannel(
            channel=name,
            width=width,
            height=height,
            encoding=encoding,
            data=data,
        )

    return packet, channels


def read_vtnl_v2_stream(stream_bytes: bytes | memoryview) -> List[Tuple[Dict[str, Any], Dict[str, BondChannel]]]:
    """Reads a length-prefixed (`[frameLen:u32][vtnlV2Bytes]`) sequence of frames."""
    mv = memoryview(stream_bytes)
    offset = 0
    out: List[Tuple[Dict[str, Any], Dict[str, BondChannel]]] = []
    while offset + 4 <= len(mv):
        (frame_len,) = struct.unpack_from("<I", mv, offset)
        offset += 4
        if offset + frame_len > len(mv):
            raise ValueError("Truncated frame in VTNL v2 stream")
        out.append(decode_vtnl_v2(mv[offset : offset + frame_len]))
        offset += frame_len
    return out
