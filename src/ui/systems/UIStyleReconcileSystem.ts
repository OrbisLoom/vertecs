import { System } from '../../core/System';
import { UIStyleComponent } from '../../components/UIStyle';
import type { Theme } from '../Theme';
import { STYLE_IMPACT } from '../styleImpact';
import { invalidateMeasure, invalidateLayout } from '../../components/UINode';
import { UINodeComponent } from '../../components/UINode';
import { UIButtonComponent } from '../../components/UIButton';

/**
 * UIStyleReconcileSystem —— 合并 + diff + 失效传播
 *
 * 阶段：PRE_RENDER -100
 *
 * 每帧对 _inputDirty 的 style：
 *   1. 合并：_resolved = theme.resolveStyle(styleType, theme, inline)
 *   2. diff：对比 _lastResolved 和 _resolved 的顶级 key，得出变更集
 *   3. 失效：按 STYLE_IMPACT 决定 invalidateMeasure / invalidateLayout
 *   4. _inputDirty = false（_lastResolved 不在这里清，等终点消费者提交）
 *
 * 参考 design.md §7.6
 */
export class UIStyleReconcileSystem extends System {
    private theme: Theme;

    constructor(theme: Theme) {
        super();
        this.theme = theme;
    }

    /** 整体换肤时 UIManager 调这个：清空 _lastResolved 并触发全树重测与重排，确保同名 token 下的字号/content/slots 变更立即生效 */
    setTheme(theme: Theme): void {
        this.theme = theme;
        for (const style of this.world.query(UIStyleComponent)) {
            style._lastResolved = null;
            style.markInputDirty();
        }
        for (const node of this.world.query(UINodeComponent)) {
            node._measureDirty = true;
            node._layoutDirty = true;
        }
    }

    update(): void {
        // 按钮的 applyThemeFields 会把子标签的 theme 改掉并 markInputDirty；
        // ECS 组件索引使用 swap-remove 不保序，销毁再重建后子标签可能排在父按钮之前。
        // 循环跑完新标脏的节点（最多 4 轮），保证同帧内所有派生样式一步收敛，
        // 杜绝首帧按钮标签 _resolved=null 导致按钮缩成纯内边距、相邻 UI 整体跳动闪一帧。
        for (let pass = 0; pass < 4; pass++) {
            let dirtiedMore = false;
            for (const style of this.world.query(UIStyleComponent)) {
                if (!style._inputDirty) continue;

                const resolved = this.theme.resolveStyle(
                    style.styleType,
                    style.theme,
                    style.inline as never,
                );
                const changedKeys = diffTopLevelKeys(style._lastResolved, resolved);

                const impact = STYLE_IMPACT.get(style.styleType as string);
                if (impact && changedKeys.length > 0) {
                    const needMeasure = changedKeys.some(k => impact.measure.includes(k));
                    const needLayout  = changedKeys.some(k => impact.layout.includes(k));
                    if (needMeasure) {
                        invalidateMeasure(this.world, style.entityId, `style:${changedKeys.join(',')}`);
                    }
                    if (needLayout) {
                        invalidateLayout(this.world, style.entityId, `style:${changedKeys.join(',')}`);
                    }
                }

                style._resolved = resolved;
                style._inputDirty = false;
                if (this.applyThemeFields(style.entityId, resolved as unknown as Record<string, unknown>)) {
                    dirtiedMore = true;
                }
            }
            if (!dirtiedMore) break;
        }
    }

    /**
     * 主题里"写了就该生效"的字段（修 E6）：
     * - padding token → 节点 padding（节点自己显式写了 padding 的以节点为准）
     * - 按钮的 text 主题 → 标签子节点的文字主题
     * 返回 true 表示有其它节点的样式被新标脏，需要在本帧再跑一轮收敛。
     */
    private applyThemeFields(entityId: number, resolved: Record<string, unknown>): boolean {
        const entity = this.world.getEntity(entityId);
        if (!entity) return false;
        const node = entity.getComponent(UINodeComponent);
        if (node && !node._paddingExplicit && ('padding' in resolved || 'background' in resolved)) {
            const v = this.theme.spacing(resolved.padding as string | undefined);
            // 皮肤的内容内缩（边框以内才是内容区）+ 主题 padding
            const bg = resolved.background as string | { normal: string } | undefined;
            const key = typeof bg === 'string' ? bg : bg?.normal;
            const box = key && this.theme.tokens.styleBoxes[key];
            const c = (box && box.content) || { top: 0, right: 0, bottom: 0, left: 0 };
            const want = { top: c.top + v, right: c.right + v, bottom: c.bottom + v, left: c.left + v };
            const p = node.padding;
            if (p.top !== want.top || p.right !== want.right || p.bottom !== want.bottom || p.left !== want.left) {
                Object.assign(p, want);
                invalidateMeasure(this.world, entityId, 'theme:padding');
            }
        }
        const btn = entity.getComponent(UIButtonComponent);
        const labelTheme = resolved.text as string | undefined;
        if (btn?.labelEntityId != null && labelTheme) {
            const ls = this.world.getEntity(btn.labelEntityId)?.getComponent(UIStyleComponent);
            if (ls && ls.theme !== labelTheme) { ls.theme = labelTheme; ls.markInputDirty(); return true; }
        }
        return false;
    }
}

/** 顶级 key diff（深相等判断，避免引用变化误报） */
function diffTopLevelKeys(a: object | null, b: object): string[] {
    if (!a) return Object.keys(b);
    const keys = new Set<string>([...Object.keys(a), ...Object.keys(b)]);
    const out: string[] = [];
    for (const k of keys) {
        if (!deepEq((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) {
            out.push(k);
        }
    }
    return out;
}

function deepEq(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a === null || b === null || a === undefined || b === undefined) return a === b;
    if (typeof a !== typeof b) return false;
    if (typeof a !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return false;
        return a.every((v, i) => deepEq(v, b[i]));
    }
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const ak = Object.keys(ao);
    const bk = Object.keys(bo);
    if (ak.length !== bk.length) return false;
    return ak.every(k => deepEq(ao[k], bo[k]));
}
