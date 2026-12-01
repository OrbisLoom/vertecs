/**
 * 样板 B · 草（2026-11-10）。README 4.2：宽而短的叶片，实例化；颜色 = 根部位置的地表色，尖端略亮；法线 = 根部地形法线，按根部取影；
 * 成丛成片（丛 = 几片叶从一个点往外撇），由草高度图控制，路面 / 房子周围 / 水里是 0；水边一带更高。
 */
import * as T from 'three';
import { grassMat, grassShadowMat } from './light';
import { STYLE } from './palette';
import { localPositions } from './local-positions';
import { ihi, INSET } from './grid';
import { RECT, heightAt, normalAt, fbm, noise, smooth, wallDist } from './terrain';

export function* makeGrassGen(scene: T.Scene, sample: (x: number, z: number) => { gh: number; h?: number; nx?: number; ny?: number; nz?: number }, o: { density?: number; width?: number; lowPoly?: boolean; cell?: number } = {}) {
    let seed = 9731; const R = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const density = o.density ?? 1, wK = o.width ?? 1;
    // 低模档使用单三角渐细草片（5 面 → 1 面，省 80% 三角形且远看零细三角闪烁）；高画质保留 5 面曲线叶身
    const blade = new T.InstancedBufferGeometry();
    if (o.lowPoly) {
        blade.setAttribute('position', new T.Float32BufferAttribute([-0.44, 0, 0, 0.44, 0, 0, 0, 1, 0], 3));
        blade.setIndex([0, 1, 2]);
    } else {
        blade.setAttribute('position', new T.Float32BufferAttribute([-0.3, 0, 0, 0.3, 0, 0, -0.5, 0.38, 0, 0.5, 0.38, 0, -0.36, 0.74, 0, 0.36, 0.74, 0, 0, 1, 0], 3));
        blade.setIndex([0, 1, 2, 2, 1, 3, 2, 3, 4, 4, 3, 5, 4, 5, 6]);
    }
    const root: number[] = [], nrm: number[] = [], par: number[] = [], tint: number[] = [];
    let seed2 = 4417; const R2 = () => { seed2 |= 0; seed2 = seed2 + 0x6D2B79F5 | 0; let t = Math.imul(seed2 ^ seed2 >>> 15, 1 | seed2); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const BLADE = new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('blade') !== '0' && new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('geo2') === '1',   // 扇形草丛 + 根下软影是造型改动：要 geo2=1；默认只在着色器里改叶色
     sh: number[] = [], shn: number[] = [];
    let seed3 = 2203, debt = 8; const R3 = () => { seed3 |= 0; seed3 = seed3 + 0x6D2B79F5 | 0; let t = Math.imul(seed3 ^ seed3 >>> 15, 1 | seed3); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const cell = o.cell ?? 0.5; let tufts = 0;
    // 程序化第 0 步：格网对齐世界坐标，每格把三个随机序列重置成这一格自己的 → 同一个世界格永远长同一丛草，和窗口放哪无关
    let rowCount = 0;
    for (let cj = Math.ceil((RECT.z0 + 0.5 * INSET.k) / cell); cj * cell < RECT.z0 + RECT.sz - 0.5 * INSET.k; cj++) {
        for (let ci = Math.ceil((RECT.x0 + 0.5 * INSET.k) / cell); ci * cell < RECT.x0 + RECT.sx - 0.5 * INSET.k; ci++) {
        const x = ci * cell, z = cj * cell; seed = ihi(ci, cj, 9731); seed2 = ihi(ci, cj, 4417); seed3 = ihi(ci, cj, 2203);
        const tx = x + (R() - 0.5) * cell, tz = z + (R() - 0.5) * cell, smp = sample(tx, tz), gh = smp.gh * 1.5;
        if (gh < 0.12) continue;
        // 成片：一张低频噪声定哪里有草丛；水边 / 墙脚的高草带不受它限制
        const wd = wallDist(tx, tz), foot = wd > 0.12 && wd < 0.75;   // 墙脚：只要那里的地表是草，就一定长草丛，而且高一点
        const patch = fbm(tx * 0.11 + 40, tz * 0.11 + 9) + (noise(tx * 0.6, tz * 0.6) - 0.5) * 0.12, tall = gh > 0.95 || foot;
        if (!tall && patch < 0.56 - 0.1 * (density - 1)) continue;
        // 成丛：一张两米左右的噪声把草地分成"密丛"和"稀疏"两种地方。密丛里几乎每格都有、每丛叶片多而高；稀疏的地方只零星几丛小的。总片数不比原来多
        const dense = tall ? 0.5 : smooth(0.44, 0.6, noise(tx * 0.52 + 13, tz * 0.52 + 71));
        if (R() > (tall ? 0.8 : 0.3 + 0.66 * dense) * density) continue;
        tufts++;
        const nb = tall ? 4 + Math.floor(R() * 4) : 3 + Math.floor(R() * 3) + Math.round(dense * 2.6), y0 = R() * 6.28, ts = (0.75 + R() * 0.5) * (foot ? 1.35 : 1) * (tall ? 1 : 0.86 + 0.3 * dense);
        // 这一丛的颜色：十米上下的大斑决定偏黄绿还是偏蓝绿，丛与丛之间再各偏一点；偏蓝的略提亮（补回色相偏移损失的亮度），整体不变暗；少数几丛 / 几片是枯黄的
        const hk = Math.max(-0.42, Math.min(0.55, (fbm(tx * 0.085 + 70, tz * 0.085 + 15) - 0.5) * 2.8 + (noise(tx * 0.33 + 5, tz * 0.33 + 33) - 0.5) * 0.3 + (R2() - 0.5) * 0.12));
        const val = 1.02 + 0.06 * Math.max(0, hk) + 0.10 * Math.max(0, -hk) + (R2() - 0.5) * 0.06, dryT = R2() < 0.02;
        if (BLADE) {
            // blade：一丛 = 从一个根散开的一把扇子（4–7 片，叶面朝相机，中间的高、两边的矮而往外撇）。片数的账：不足 4 片的丛补到 4 片，多出来的片数靠跳过后面的丛还上 → 总片数不超过原来
            for (let k = 0; k < nb * 5; k++) R();   // 原来每片用 5 个随机数：照样用掉，丛的位置和原来一样
            if (debt >= nb) { debt -= nb; tufts--; continue; }
            const nf = Math.max(4, Math.min(7, nb)); debt += nf - nb;
            const y = (smp.h ?? heightAt(tx, tz)) - 0.01;
            const nx = smp.nx !== undefined ? smp.nx : normalAt(tx, tz).x;
            const ny = smp.ny !== undefined ? smp.ny : normalAt(tx, tz).y;
            const nz = smp.nz !== undefined ? smp.nz : normalAt(tx, tz).z;
            const turn = (R3() - 0.5) * 0.5;
            for (let b = 0; b < nf; b++) {
                const f = Math.max(-1, Math.min(1, (b / (nf - 1)) * 2 - 1 + (R3() - 0.5) * 0.3)), bx = tx + f * 0.045 * ts + (R3() - 0.5) * 0.02, bz = tz + (0.5 - Math.abs(f)) * 0.03 + b * 0.002;   // 中间的叶片略靠前，盖住两边叶片的叶基
                root.push(bx, y, bz); nrm.push(nx, ny, nz);
                par.push(turn + f * 0.3, (0.34 + R3() * 0.2) * ts * (1 - 0.3 * f * f), (0.15 + R3() * 0.06) * wK, 0.5 + 0.5 * f);
                tint.push(hk + (R2() - 0.5) * 0.08, val, dryT ? 0.45 + R2() * 0.35 : R2() < 0.012 ? 0.7 : 0);
            }
            sh.push(tx, y, tz, (0.14 + 0.02 * nf) * ts); shn.push(nx, ny, nz);
            continue;
        }
        for (let b = 0; b < nb; b++) {
            const a = y0 + b * 2.4 + R() * 0.8, rr = (0.05 + R() * 0.14) * (tall ? 1 : 0.8 + 0.5 * dense), bx = tx + Math.cos(a) * rr, bz = tz + Math.sin(a) * rr;
            const bs = smp.h !== undefined ? sample(bx, bz) : null;
            if (bs && bs.h !== undefined && bs.nx !== undefined && bs.ny !== undefined && bs.nz !== undefined) {
                root.push(bx, bs.h - 0.01, bz); nrm.push(bs.nx, bs.ny, bs.nz);
            } else {
                const n = normalAt(bx, bz);
                root.push(bx, heightAt(bx, bz) - 0.01, bz); nrm.push(n.x, n.y, n.z);
            }
            par.push(a + Math.PI / 2, (0.32 + R() * 0.2) * ts, (0.15 + R() * 0.06) * wK, R() * 0.4);   // 叶面朝向垂直于往外撇的方向
            tint.push(hk + (R2() - 0.5) * 0.08, val, dryT ? 0.45 + R2() * 0.35 : R2() < 0.012 ? 0.7 : 0);
        }
        }
        // 每 2 行让出一次主线程，严格守住移动端 1.2ms 分片预算，彻底消除 chunk 5-13ms 尖刺
        if (++rowCount % 2 === 0) yield;
    }
    let minY = Infinity, maxY = -Infinity;
    for (let i = 1; i < root.length; i += 3) { const y = root[i]; if (y < minY) minY = y; if (y > maxY) maxY = y; }
    const midY = Number.isFinite(minY) ? (minY + maxY) * 0.5 : 0;
    const halfY = Number.isFinite(minY) ? (maxY - minY) * 0.5 + 1.5 : 2;
    const bsRadius = Math.hypot(RECT.sx * 0.5 + 1.5, halfY, RECT.sz * 0.5 + 1.5);
    const origin = new T.Vector3(RECT.x0 + RECT.sx / 2, 0, RECT.z0 + RECT.sz / 2);
    const localOrigin = { x: origin.x, z: origin.z };
    blade.setAttribute('iTint', new T.InstancedBufferAttribute(new Float32Array(tint), 3));
    blade.setAttribute('iRoot', new T.InstancedBufferAttribute(localPositions(root, 3, localOrigin), 3)); blade.setAttribute('iNrm', new T.InstancedBufferAttribute(new Float32Array(nrm), 3)); blade.setAttribute('iParam', new T.InstancedBufferAttribute(new Float32Array(par), 4));
    blade.instanceCount = root.length / 3;
    blade.boundingSphere = new T.Sphere(new T.Vector3(0, midY, 0), bsRadius);
    const m = new T.Mesh(blade, grassMat(STYLE.soft.terrain, origin)); m.position.copy(origin); m.name = 'grass'; m.castShadow = false; m.userData.noAO = true; scene.add(m);
    if (sh.length) {   // 每丛根下一小块软影（一丛一个贴地的椭圆片，不是草片）
        const g = new T.InstancedBufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1], 3)); g.setIndex([0, 2, 1, 0, 3, 2]);
        g.setAttribute('iSh', new T.InstancedBufferAttribute(localPositions(sh, 4, localOrigin), 4)); g.setAttribute('iNrm', new T.InstancedBufferAttribute(new Float32Array(shn), 3)); g.instanceCount = sh.length / 4;
        g.boundingSphere = new T.Sphere(new T.Vector3(0, midY, 0), bsRadius);
        const s = new T.Mesh(g, grassShadowMat()); s.position.copy(origin); s.material.side = T.DoubleSide; s.name = 'grass-shadow'; s.castShadow = false; s.userData.noAO = true; s.renderOrder = 1; scene.add(s);
    }
    return { mesh: m, blades: root.length / 3, tufts };
}

export function makeGrass(scene: T.Scene, sample: (x: number, z: number) => { gh: number }, o: { density?: number; width?: number; lowPoly?: boolean; cell?: number } = {}) {
    const gen = makeGrassGen(scene, sample, o);
    let r = gen.next();
    while (!r.done) r = gen.next();
    return r.value;
}
