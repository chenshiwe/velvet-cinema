#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Zero-dependency ISO/IEC 18004 QR Code (Version 1-6, EC Level L, Byte Mode) -> SVG generator.
Used for 100% offline local LAN mobile QR code generation without external APIs.
"""

from __future__ import annotations

# (version, size, total_codewords, data_codewords, ec_codewords, align_coords)
# EC Level L: Versions 1-5 have 1 single RS block; Version 6 has 2 blocks (68 data + 18 ec each).
VERSION_SPECS = [
    (1, 21, 26, 19, 7, 1, []),
    (2, 25, 44, 34, 10, 1, [6, 18]),
    (3, 29, 70, 55, 15, 1, [6, 22]),
    (4, 33, 100, 80, 20, 1, [6, 26]),
    (5, 37, 134, 108, 26, 1, [6, 30]),
    (6, 41, 172, 136, 18, 2, [6, 34]),
]

# GF(256) with primitive polynomial 0x11D
_EXP = [0] * 512
_LOG = [0] * 256
_x = 1
for _i in range(255):
    _EXP[_i] = _x
    _LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D
for _i in range(255, 512):
    _EXP[_i] = _EXP[_i - 255]


def _gf_mul(a: int, b: int) -> int:
    if a == 0 or b == 0:
        return 0
    return _EXP[_LOG[a] + _LOG[b]]


def _rs_generator(degree: int) -> list[int]:
    poly = [1]
    for i in range(degree):
        root = _EXP[i]
        nxt = [0] * (len(poly) + 1)
        for j, coeff in enumerate(poly):
            nxt[j] ^= coeff
            nxt[j + 1] ^= _gf_mul(coeff, root)
        poly = nxt
    return poly


def _rs_encode(data: list[int], ec_len: int) -> list[int]:
    gen = _rs_generator(ec_len)
    rem = list(data) + [0] * ec_len
    for i in range(len(data)):
        factor = rem[i]
        if factor != 0:
            for j in range(len(gen)):
                rem[i + j] ^= _gf_mul(gen[j], factor)
    return rem[len(data):]


def _encode_data(payload: bytes) -> tuple[tuple, list[int]]:
    n = len(payload)
    spec = None
    for s in VERSION_SPECS:
        # 4 bits mode + 8 bits len + 8*n bits data <= data_codewords*8
        if 4 + 8 + 8 * n <= s[3] * 8:
            spec = s
            break
    if spec is None:
        raise ValueError("Payload too long for compact QR encoder")

    data_cw = spec[3]
    ec_per_block = spec[4]
    num_blocks = spec[5]

    bits: list[int] = []

    def push(val: int, width: int) -> None:
        for b in range(width - 1, -1, -1):
            bits.append((val >> b) & 1)

    push(0b0100, 4)  # Byte mode
    push(n, 8)
    for byte in payload:
        push(byte, 8)

    cap_bits = data_cw * 8
    # Terminator (up to 4 zero bits)
    for _ in range(min(4, cap_bits - len(bits))):
        bits.append(0)
    # Pad to byte boundary
    while len(bits) % 8 != 0:
        bits.append(0)

    codewords = []
    for i in range(0, len(bits), 8):
        v = 0
        for b in bits[i : i + 8]:
            v = (v << 1) | b
        codewords.append(v)

    pad_bytes = [0xEC, 0x11]
    idx = 0
    while len(codewords) < data_cw:
        codewords.append(pad_bytes[idx & 1])
        idx += 1

    # Split into RS blocks & interleave
    blk_len = data_cw // num_blocks
    data_blocks = [codewords[i * blk_len : (i + 1) * blk_len] for i in range(num_blocks)]
    ec_blocks = [_rs_encode(b, ec_per_block) for b in data_blocks]

    interleaved: list[int] = []
    for i in range(blk_len):
        for b in data_blocks:
            interleaved.append(b[i])
    for i in range(ec_per_block):
        for eb in ec_blocks:
            interleaved.append(eb[i])

    return spec, interleaved


def _format_bits(mask: int) -> int:
    # EC Level L = 01
    data = (0b01 << 3) | mask
    rem = data << 10
    for i in range(4, -1, -1):
        if rem & (1 << (i + 10)):
            rem ^= 0b10100110111 << i
    return ((data << 10) | rem) ^ 0b101010000010010


def _mask_cond(mask: int, r: int, c: int) -> bool:
    if mask == 0:
        return (r + c) % 2 == 0
    if mask == 1:
        return r % 2 == 0
    if mask == 2:
        return c % 3 == 0
    if mask == 3:
        return (r + c) % 3 == 0
    if mask == 4:
        return ((r // 2) + (c // 3)) % 2 == 0
    if mask == 5:
        return ((r * c) % 2) + ((r * c) % 3) == 0
    if mask == 6:
        return (((r * c) % 2) + ((r * c) % 3)) % 2 == 0
    return (((r + c) % 2) + ((r * c) % 3)) % 2 == 0


def _build_matrix(text: str) -> list[list[int]]:
    spec, codewords = _encode_data(text.encode("utf-8"))
    _, size, _, _, _, _, align = spec

    grid = [[0] * size for _ in range(size)]
    func = [[False] * size for _ in range(size)]

    def set_func(r: int, c: int, val: int) -> None:
        if 0 <= r < size and 0 <= c < size:
            grid[r][c] = val
            func[r][c] = True

    # Finder patterns + separators
    for fr, fc in [(0, 0), (0, size - 7), (size - 7, 0)]:
        for dr in range(-1, 8):
            for dc in range(-1, 8):
                r, c = fr + dr, fc + dc
                if 0 <= r < size and 0 <= c < size:
                    in_outer = 0 <= dr <= 6 and 0 <= dc <= 6
                    on_border = dr in (0, 6) or dc in (0, 6)
                    in_center = 2 <= dr <= 4 and 2 <= dc <= 4
                    set_func(r, c, 1 if (in_outer and (on_border or in_center)) else 0)

    # Alignment patterns
    for ar in align:
        for ac in align:
            if func[ar][ac]:
                continue
            for dr in range(-2, 3):
                for dc in range(-2, 3):
                    val = 1 if (max(abs(dr), abs(dc)) != 1) else 0
                    set_func(ar + dr, ac + dc, val)

    # Timing patterns
    for i in range(8, size - 8):
        val = 1 if i % 2 == 0 else 0
        if not func[6][i]:
            set_func(6, i, val)
        if not func[i][6]:
            set_func(i, 6, val)

    # Reserve format info areas & dark module
    copy1 = [
        (8, 0), (8, 1), (8, 2), (8, 3), (8, 4), (8, 5), (8, 7), (8, 8),
        (7, 8), (5, 8), (4, 8), (3, 8), (2, 8), (1, 8), (0, 8),
    ]
    copy2 = [
        (size - 1, 8), (size - 2, 8), (size - 3, 8), (size - 4, 8),
        (size - 5, 8), (size - 6, 8), (size - 7, 8),
        (8, size - 8), (8, size - 7), (8, size - 6), (8, size - 5),
        (8, size - 4), (8, size - 3), (8, size - 2), (8, size - 1),
    ]
    for r, c in copy1 + copy2:
        set_func(r, c, 0)
    set_func(size - 8, 8, 1)  # Fixed dark module

    # Place data bits in upward/downward 2-column zig-zag
    bit_stream: list[int] = []
    for cw in codewords:
        for b in range(7, -1, -1):
            bit_stream.append((cw >> b) & 1)

    bi = 0
    upward = True
    col = size - 1
    while col > 0:
        if col == 6:
            col -= 1
        rows = range(size - 1, -1, -1) if upward else range(size)
        for r in rows:
            for dc in (0, -1):
                c = col + dc
                if not func[r][c]:
                    grid[r][c] = bit_stream[bi] if bi < len(bit_stream) else 0
                    bi += 1
        upward = not upward
        col -= 2

    # Choose best mask (simple balance + run penalty)
    best_grid = None
    best_score = 10**9
    for mask in range(8):
        cand = [row[:] for row in grid]
        for r in range(size):
            for c in range(size):
                if not func[r][c] and _mask_cond(mask, r, c):
                    cand[r][c] ^= 1
        fmt = _format_bits(mask)
        for i in range(15):
            bit = (fmt >> (14 - i)) & 1
            r1, c1 = copy1[i]
            r2, c2 = copy2[i]
            cand[r1][c1] = bit
            cand[r2][c2] = bit

        # Penalty heuristic: dark/light balance + long same-color runs
        dark = sum(sum(row) for row in cand)
        score = abs(dark * 2 - size * size) * 2
        for r in range(size):
            run = 1
            for c in range(1, size):
                if cand[r][c] == cand[r][c - 1]:
                    run += 1
                    if run == 5:
                        score += 3
                    elif run > 5:
                        score += 1
                else:
                    run = 1
        if score < best_score:
            best_score = score
            best_grid = cand

    return best_grid or grid


def make_qr_svg(text: str, fg: str = "#16110b", bg: str = "#f5efe6", border: int = 3) -> str:
    matrix = _build_matrix(text)
    size = len(matrix)
    vb = size + border * 2
    rects = []
    for r, row in enumerate(matrix):
        for c, val in enumerate(row):
            if val:
                rects.append(f'<rect x="{c + border}" y="{r + border}" width="1" height="1"/>')
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {vb} {vb}" shape-rendering="crispEdges">'
        f'<rect width="{vb}" height="{vb}" fill="{bg}" rx="2"/>'
        f'<g fill="{fg}">{"".join(rects)}</g>'
        f"</svg>"
    )
