import { Vec2 } from '../math/Vec2';
import type { ColliderShape } from '../components/Collider2D';

/** 碰撞检测结果 */
export interface CollisionResult {
    /** 碰撞法线（从 A 指向 B），已归一化 */
    normal: Vec2;
    /** 穿透深度（正值） */
    depth: number;
}

/**
 * 碰撞检测算法集合
 *
 * 所有方法为纯函数，不修改输入。
 * 位置参数 = Transform2D.worldPosition + Collider2D.offset。
 */
export namespace Collision {
    /**
     * 统一入口：根据两个形状类型分派到具体算法
     */
    export function test(
        posA: Vec2, shapeA: ColliderShape,
        posB: Vec2, shapeB: ColliderShape,
    ): CollisionResult | null {
        const tA = shapeA.type;
        const tB = shapeB.type;

        if (tA === 'aabb' && tB === 'aabb') {
            return testAABBvsAABB(posA, shapeA, posB, shapeB);
        }
        if (tA === 'circle' && tB === 'circle') {
            return testCircleVsCircle(posA, shapeA, posB, shapeB);
        }
        if (tA === 'aabb' && tB === 'circle') {
            return testAABBvsCircle(posA, shapeA, posB, shapeB);
        }
        if (tA === 'circle' && tB === 'aabb') {
            const r = testAABBvsCircle(posB, shapeB, posA, shapeA);
            if (r) r.normal.negate(); // 翻转法线方向
            return r;
        }
        if (tA === 'polygon' && tB === 'polygon') {
            return testPolygonVsPolygon(posA, shapeA.vertices, posB, shapeB.vertices);
        }
        // polygon vs aabb: 把 aabb 转成 polygon
        if (tA === 'polygon' && tB === 'aabb') {
            return testPolygonVsPolygon(posA, shapeA.vertices, posB, aabbToVertices(posB, shapeB));
        }
        if (tA === 'aabb' && tB === 'polygon') {
            const r = testPolygonVsPolygon(posB, shapeB.vertices, posA, aabbToVertices(posA, shapeA));
            if (r) r.normal.negate();
            return r;
        }
        // polygon vs circle: 暂不支持，后续可加
        return null;
    }

    // ══════════════════════════════════════════════════
    //  AABB vs AABB
    // ══════════════════════════════════════════════════

    export function testAABBvsAABB(
        posA: Vec2, a: { type: 'aabb'; width: number; height: number },
        posB: Vec2, b: { type: 'aabb'; width: number; height: number },
    ): CollisionResult | null {
        const halfAW = a.width / 2, halfAH = a.height / 2;
        const halfBW = b.width / 2, halfBH = b.height / 2;

        const dx = posB.x - posA.x;
        const dy = posB.y - posA.y;

        const overlapX = halfAW + halfBW - Math.abs(dx);
        if (overlapX <= 0) return null;

        const overlapY = halfAH + halfBH - Math.abs(dy);
        if (overlapY <= 0) return null;

        // 选择穿透最浅的轴作为分离轴
        if (overlapX < overlapY) {
            return {
                normal: new Vec2(dx > 0 ? 1 : -1, 0),
                depth: overlapX,
            };
        } else {
            return {
                normal: new Vec2(0, dy > 0 ? 1 : -1),
                depth: overlapY,
            };
        }
    }

    // ══════════════════════════════════════════════════
    //  Circle vs Circle
    // ══════════════════════════════════════════════════

    export function testCircleVsCircle(
        posA: Vec2, a: { type: 'circle'; radius: number },
        posB: Vec2, b: { type: 'circle'; radius: number },
    ): CollisionResult | null {
        const dx = posB.x - posA.x;
        const dy = posB.y - posA.y;
        const distSq = dx * dx + dy * dy;
        const radiusSum = a.radius + b.radius;

        if (distSq >= radiusSum * radiusSum) return null;

        const dist = Math.sqrt(distSq);
        if (dist === 0) {
            // 完全重叠，随便给个方向
            return { normal: new Vec2(1, 0), depth: radiusSum };
        }

        return {
            normal: new Vec2(dx / dist, dy / dist),
            depth: radiusSum - dist,
        };
    }

    // ══════════════════════════════════════════════════
    //  AABB vs Circle
    // ══════════════════════════════════════════════════

    export function testAABBvsCircle(
        aabbPos: Vec2, aabb: { type: 'aabb'; width: number; height: number },
        circlePos: Vec2, circle: { type: 'circle'; radius: number },
    ): CollisionResult | null {
        const halfW = aabb.width / 2;
        const halfH = aabb.height / 2;

        // 找到 AABB 上离圆心最近的点
        const closestX = Math.max(aabbPos.x - halfW, Math.min(circlePos.x, aabbPos.x + halfW));
        const closestY = Math.max(aabbPos.y - halfH, Math.min(circlePos.y, aabbPos.y + halfH));

        const dx = circlePos.x - closestX;
        const dy = circlePos.y - closestY;
        const distSq = dx * dx + dy * dy;

        if (distSq >= circle.radius * circle.radius) return null;

        const dist = Math.sqrt(distSq);
        if (dist === 0) {
            // 圆心在 AABB 内部
            const overlapX = halfW - Math.abs(circlePos.x - aabbPos.x) + circle.radius;
            const overlapY = halfH - Math.abs(circlePos.y - aabbPos.y) + circle.radius;
            if (overlapX < overlapY) {
                return {
                    normal: new Vec2(circlePos.x > aabbPos.x ? 1 : -1, 0),
                    depth: overlapX,
                };
            } else {
                return {
                    normal: new Vec2(0, circlePos.y > aabbPos.y ? 1 : -1),
                    depth: overlapY,
                };
            }
        }

        return {
            normal: new Vec2(dx / dist, dy / dist),
            depth: circle.radius - dist,
        };
    }

    // ══════════════════════════════════════════════════
    //  Polygon vs Polygon (SAT)
    // ══════════════════════════════════════════════════

    export function testPolygonVsPolygon(
        posA: Vec2, vertsA: Vec2[],
        posB: Vec2, vertsB: Vec2[],
    ): CollisionResult | null {
        // 转为世界坐标
        const worldA = vertsA.map(v => new Vec2(v.x + posA.x, v.y + posA.y));
        const worldB = vertsB.map(v => new Vec2(v.x + posB.x, v.y + posB.y));

        let minDepth = Infinity;
        let minNormal = new Vec2(0, 0);

        // 检查 A 的所有边法线
        const resultA = satCheck(worldA, worldB);
        if (!resultA) return null;
        if (resultA.depth < minDepth) {
            minDepth = resultA.depth;
            minNormal = resultA.normal;
        }

        // 检查 B 的所有边法线
        const resultB = satCheck(worldB, worldA);
        if (!resultB) return null;
        if (resultB.depth < minDepth) {
            minDepth = resultB.depth;
            minNormal = resultB.normal;
        }

        // 确保法线从 A 指向 B
        const centerDir = new Vec2(posB.x - posA.x, posB.y - posA.y);
        if (minNormal.dot(centerDir) < 0) {
            minNormal.negate();
        }

        return { normal: minNormal, depth: minDepth };
    }

    function satCheck(polyA: Vec2[], polyB: Vec2[]): { normal: Vec2; depth: number } | null {
        let minDepth = Infinity;
        let minNormal = new Vec2(0, 0);

        for (let i = 0; i < polyA.length; i++) {
            const j = (i + 1) % polyA.length;
            const edge = new Vec2(polyA[j].x - polyA[i].x, polyA[j].y - polyA[i].y);
            const axis = new Vec2(-edge.y, edge.x).normalize();

            const [minA, maxA] = projectPolygon(polyA, axis);
            const [minB, maxB] = projectPolygon(polyB, axis);

            if (maxA <= minB || maxB <= minA) return null; // 分离轴找到

            const depth = Math.min(maxA - minB, maxB - minA);
            if (depth < minDepth) {
                minDepth = depth;
                minNormal = axis;
            }
        }

        return { normal: minNormal, depth: minDepth };
    }

    function projectPolygon(poly: Vec2[], axis: Vec2): [number, number] {
        let min = Infinity;
        let max = -Infinity;
        for (const v of poly) {
            const proj = v.x * axis.x + v.y * axis.y;
            if (proj < min) min = proj;
            if (proj > max) max = proj;
        }
        return [min, max];
    }

    function aabbToVertices(
        _pos: Vec2,
        shape: { type: 'aabb'; width: number; height: number },
    ): Vec2[] {
        const hw = shape.width / 2;
        const hh = shape.height / 2;
        // 返回局部坐标顶点（不加 pos，testPolygonVsPolygon 会加）
        return [
            new Vec2(-hw, -hh),
            new Vec2(hw, -hh),
            new Vec2(hw, hh),
            new Vec2(-hw, hh),
        ];
    }
}
