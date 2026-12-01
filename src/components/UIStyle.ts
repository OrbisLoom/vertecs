import { Component } from '../core/Component';
import type { UIStyleRegistry, DeepPartial } from '../ui/StyleRegistry';

/**
 * UI 节点的样式挂靠 —— 参考 design.md §7.5
 *
 * 数据字段（设计意图）：
 *   styleType / theme / inline
 *
 * 管道字段（下划线前缀）：
 *   _resolved       合并缓存（theme + inline 深合并的结果）
 *   _lastResolved   上次"落地"到渲染器的版本；下一轮 diff 的基准
 *   _inputDirty     theme/inline 变过，_resolved 需重新合并
 *
 * 生命周期：
 *   setTheme/setInline → _resolved=null, _inputDirty=true
 *   UIStyleReconcileSystem → 合并 + diff + 失效传播，_inputDirty=false
 *   Measure/Layout/RenderSync/NineSlice 各系统 → 读 _resolved
 *   终点消费者（text/image 是 UIRenderSync；panel/button 是 NineSlice） →
 *     写完渲染器后提交 _lastResolved = _resolved
 */
export class UIStyleComponent extends Component {
    styleType: keyof UIStyleRegistry;
    theme: string;
    inline: DeepPartial<UIStyleRegistry[keyof UIStyleRegistry]> | null;

    _resolved: UIStyleRegistry[keyof UIStyleRegistry] | null = null;
    _lastResolved: UIStyleRegistry[keyof UIStyleRegistry] | null = null;
    _inputDirty: boolean = true;

    constructor(options: {
        styleType: keyof UIStyleRegistry;
        theme?: string;
        inline?: DeepPartial<UIStyleRegistry[keyof UIStyleRegistry]> | null;
    }) {
        super();
        this.styleType = options.styleType;
        this.theme = options.theme ?? 'default';
        this.inline = options.inline ?? null;
    }

    setTheme(themeName: string): void {
        if (this.theme === themeName) return;
        this.theme = themeName;
        this._resolved = null;
        this._inputDirty = true;
    }

    setInline<K extends keyof UIStyleRegistry>(
        inline: DeepPartial<UIStyleRegistry[K]> | null,
    ): void {
        this.inline = inline as DeepPartial<UIStyleRegistry[keyof UIStyleRegistry]> | null;
        this._resolved = null;
        this._inputDirty = true;
    }

    /** 外部强制触发重算（如 theme 对象本身被替换时，UIManager 调这个） */
    markInputDirty(): void {
        this._resolved = null;
        this._inputDirty = true;
    }
}
