import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import type { ComponentClass } from '../core/types';
import { getDebugRegistry } from './debug-decorator';

export interface DebugInspectorOptions {
    inspectContainer: HTMLElement;
    entityListContainer: HTMLElement;
    /** 值更新频率：每隔多少帧更新一次（默认 8，120fps 下约 15fps） */
    updateEveryNFrames?: number;
}

/**
 * 调试检查器（v2 — 事件驱动 + 按需刷新）
 *
 * 设计参考 Unity Inspector：
 * 1. 实体列表：只在 create/destroy 时增删 DOM 节点，不轮询不重建
 * 2. 组件数据：只读取选中实体的数据，每 100ms 更新 textContent
 * 3. 未选中时：只显示组件类型汇总计数（零开销）
 */
export class DebugInspector {
    private world: World;
    private inspectEl: HTMLElement;
    private entityListEl: HTMLElement;

    private selectedEntityId: number | null = null;

    // ── 实体列表 DOM 缓存（不重建，只增删节点）──
    private entityNodes = new Map<number, HTMLElement>();
    private countLabel!: HTMLElement;
    private logEl!: HTMLElement;
    private entityLog: string[] = [];

    // ── Inspector 值节点缓存（选中时创建，只更新 textContent）──
    private valueNodes = new Map<string, HTMLElement>();
    private frameCounter = 0;
    private updateEveryNFrames: number;

    constructor(world: World, options: DebugInspectorOptions) {
        this.world = world;
        this.inspectEl = options.inspectContainer;
        this.entityListEl = options.entityListContainer;
        this.updateEveryNFrames = options.updateEveryNFrames ?? 8;
    }

    private started = false;

    start(): void {
        if (this.started) return;
        this.started = true;

        this.buildEntityListShell();

        for (const entity of this.world.getEntities()) {
            this.addEntityNode(entity);
        }
        this.updateCount();
        this.renderSummary();

        this.world.events.on('entityCreated', this.onEntityCreated);
        this.world.events.on('entityDestroyed', this.onEntityDestroyed);

        this.entityListEl.addEventListener('click', this.onEntityListClick);
        this.inspectEl.addEventListener('click', this.onInspectClick);
    }

    stop(): void {
        if (!this.started) return;
        this.started = false;

        this.world.events.off('entityCreated', this.onEntityCreated);
        this.world.events.off('entityDestroyed', this.onEntityDestroyed);
        this.entityListEl.removeEventListener('click', this.onEntityListClick);
        this.inspectEl.removeEventListener('click', this.onInspectClick);
        this.entityNodes.clear();
        this.valueNodes.clear();
    }

    /**
     * 由 SandboxRunner 在 RAF 循环内调用。
     * 不用 setInterval——和渲染同步在一个帧内执行，不会抢占下一帧的预算。
     * 内部用帧计数器节流，不是每帧都更新 DOM。
     */
    tick(): void {
        this.frameCounter++;
        if (this.frameCounter % this.updateEveryNFrames !== 0) return;
        this.updateSelectedValues();
    }

    // ══════════════════════════════════════════════════
    //  实体列表（事件驱动，不轮询）
    // ══════════════════════════════════════════════════

    private buildEntityListShell(): void {
        this.entityListEl.innerHTML = '';

        this.countLabel = document.createElement('div');
        this.countLabel.style.cssText = 'font-size:10px;color:var(--text-dim);margin-bottom:4px';
        this.entityListEl.appendChild(this.countLabel);

        // 实体列表容器
        const list = document.createElement('div');
        list.id = 'entity-items';
        this.entityListEl.appendChild(list);

        // 日志区
        this.logEl = document.createElement('div');
        this.logEl.style.cssText = 'margin-top:8px;border-top:1px solid var(--border);padding-top:6px;font-size:10px';
        this.entityListEl.appendChild(this.logEl);
    }

    private addEntityNode(entity: Entity): void {
        const el = document.createElement('div');
        el.className = 'entity-item';
        el.dataset.eid = String(entity.id);
        el.textContent = `#${entity.id} ${entity.name}`;
        this.entityNodes.set(entity.id, el);
        this.entityListEl.querySelector('#entity-items')!.appendChild(el);
    }

    private removeEntityNode(id: number): void {
        const el = this.entityNodes.get(id);
        if (el) {
            el.remove();
            this.entityNodes.delete(id);
        }
    }

    private updateCount(): void {
        this.countLabel.textContent = `${this.entityNodes.size} entities`;
    }

    private onEntityCreated = (entity: Entity): void => {
        this.addEntityNode(entity);
        this.updateCount();
        this.pushLog(`+ #${entity.id} ${entity.name}`, true);
        // 汇总面板也需要更新计数
        if (this.selectedEntityId === null) this.renderSummary();
    };

    private onEntityDestroyed = (entity: Entity): void => {
        this.removeEntityNode(entity.id);
        this.updateCount();
        this.pushLog(`- #${entity.id} ${entity.name}`, false);
        if (this.selectedEntityId === entity.id) {
            this.selectEntity(null);
        }
        if (this.selectedEntityId === null) this.renderSummary();
    };

    private pushLog(msg: string, isCreate: boolean): void {
        this.entityLog.push(msg);
        if (this.entityLog.length > 30) this.entityLog.shift();

        const line = document.createElement('div');
        line.style.color = isCreate ? '#66bb6a' : '#ef5350';
        line.textContent = msg;
        this.logEl.appendChild(line);

        // 限制 DOM 中的日志条数
        while (this.logEl.childElementCount > 15) {
            this.logEl.removeChild(this.logEl.firstChild!);
        }
    }

    // ══════════════════════════════════════════════════
    //  选中/取消选中
    // ══════════════════════════════════════════════════

    selectEntity(id: number | null): void {
        // 取消旧选中的高亮
        if (this.selectedEntityId !== null) {
            const oldEl = this.entityNodes.get(this.selectedEntityId);
            if (oldEl) oldEl.classList.remove('selected');
        }

        this.selectedEntityId = id;

        // 设置新选中的高亮
        if (id !== null) {
            const newEl = this.entityNodes.get(id);
            if (newEl) newEl.classList.add('selected');
        }

        this.valueNodes.clear();

        if (id === null) {
            this.renderSummary();
        } else {
            this.renderEntityInspector(id);
        }
    }

    // ══════════════════════════════════════════════════
    //  Inspector: 汇总模式（未选中）
    // ══════════════════════════════════════════════════

    /** 汇总：只显示组件类型 + 实例计数，零字段读取 */
    private renderSummary(): void {
        const registry = getDebugRegistry();
        if (registry.size === 0) {
            this.inspectEl.innerHTML = '<div style="color:var(--text-dim);font-size:11px">No @debug components</div>';
            return;
        }

        let html = '';
        for (const [cls, meta] of registry) {
            const count = this.world.query(cls).length;
            html += `<div class="inspect-row">`;
            html += `<span class="key">${meta.name}</span>`;
            html += `<span class="val">${count}</span>`;
            html += `</div>`;
        }

        this.inspectEl.innerHTML = html || '<div style="color:var(--text-dim);font-size:11px">No instances</div>';
    }

    // ══════════════════════════════════════════════════
    //  Inspector: 实体详情模式（选中后）
    // ══════════════════════════════════════════════════

    /** 一次性构建选中实体的 inspector DOM（字段名 + 空的值节点） */
    private renderEntityInspector(id: number): void {
        const entity = this.world.getEntity(id);
        if (!entity) {
            this.inspectEl.innerHTML = '<div style="color:var(--text-dim);font-size:11px">Entity not found</div>';
            return;
        }

        const registry = getDebugRegistry();
        this.valueNodes.clear();
        this.inspectEl.innerHTML = '';

        // 标题行
        const header = document.createElement('div');
        header.style.cssText = 'font-size:11px;margin-bottom:6px';
        header.innerHTML =
            `<span style="color:var(--accent);font-weight:600">Entity #${entity.id}</span>` +
            ` <span style="color:var(--text-dim)">${entity.name}</span>` +
            ` <span id="debug-deselect" style="cursor:pointer;color:var(--accent);margin-left:6px">[×]</span>`;
        this.inspectEl.appendChild(header);

        if (entity.tags.size > 0) {
            const tagsEl = document.createElement('div');
            tagsEl.style.cssText = 'color:var(--group-text);font-size:10px;margin-bottom:6px';
            tagsEl.textContent = `tags: ${[...entity.tags].join(', ')}`;
            this.inspectEl.appendChild(tagsEl);
        }

        // 遍历所有组件，为每个字段创建一行 DOM
        const allComponents = entity.getAllComponents();
        for (const comp of allComponents) {
            const cls = comp.constructor as ComponentClass;
            const meta = registry.get(cls);
            const name = meta?.name ?? cls.name;

            // 组件标题
            const titleEl = document.createElement('div');
            titleEl.style.cssText = `font-size:10px;font-weight:600;margin:6px 0 2px;color:${meta ? 'var(--accent)' : 'var(--text-dim)'}`;
            titleEl.textContent = name;
            this.inspectEl.appendChild(titleEl);

            // 字段列表
            const fields = meta?.fields ?? this.getEnumerableFields(comp);
            for (const field of fields) {
                const row = document.createElement('div');
                row.className = 'inspect-row';

                const keyEl = document.createElement('span');
                keyEl.className = 'key';
                keyEl.textContent = field;

                const valEl = document.createElement('span');
                valEl.className = 'val';
                valEl.textContent = this.formatValue(this.readField(comp, field));

                row.appendChild(keyEl);
                row.appendChild(valEl);
                this.inspectEl.appendChild(row);

                // 缓存值节点，后续只更新 textContent
                this.valueNodes.set(`${cls.name}:${field}`, valEl);
            }
        }

        // 立即填充一次值
        this.updateSelectedValues();
    }

    /** 定时更新：只修改已有 DOM 节点的 textContent，不碰 DOM 结构 */
    private updateSelectedValues(): void {
        if (this.selectedEntityId === null) return;
        const entity = this.world.getEntity(this.selectedEntityId);
        if (!entity) {
            this.selectEntity(null);
            return;
        }

        const registry = getDebugRegistry();
        const allComponents = entity.getAllComponents();

        for (const comp of allComponents) {
            const cls = comp.constructor as ComponentClass;
            const meta = registry.get(cls);
            const fields = meta?.fields ?? this.getEnumerableFields(comp);

            for (const field of fields) {
                const nodeKey = `${cls.name}:${field}`;
                const valEl = this.valueNodes.get(nodeKey);
                if (!valEl) continue;

                const newText = this.formatValue(this.readField(comp, field));
                // 只有值变了才写 DOM（避免无谓的重绘）
                if (valEl.textContent !== newText) {
                    valEl.textContent = newText;
                }
            }
        }
    }

    // ══════════════════════════════════════════════════
    //  事件委托
    // ══════════════════════════════════════════════════

    private onEntityListClick = (e: MouseEvent): void => {
        const target = (e.target as HTMLElement).closest('[data-eid]') as HTMLElement | null;
        if (!target) return;
        const id = parseInt(target.dataset.eid!);
        this.selectEntity(this.selectedEntityId === id ? null : id);
    };

    private onInspectClick = (e: MouseEvent): void => {
        if ((e.target as HTMLElement).closest('#debug-deselect')) {
            this.selectEntity(null);
        }
    };

    // ══════════════════════════════════════════════════
    //  工具方法
    // ══════════════════════════════════════════════════

    private readField(obj: any, path: string): unknown {
        const parts = path.split('.');
        let current = obj;
        for (const part of parts) {
            if (current == null) return undefined;
            current = current[part];
        }
        return current;
    }

    private getEnumerableFields(obj: any): string[] {
        const skip = new Set(['entityId']);
        const fields: string[] = [];
        for (const key of Object.keys(obj)) {
            if (skip.has(key)) continue;
            const value = obj[key];
            if (typeof value === 'function') continue;
            if (value?.constructor?.name === 'Graphics' || value?.constructor?.name === 'Sprite') continue;

            if (value && typeof value === 'object' && 'x' in value && 'y' in value && Object.keys(value).length <= 3) {
                fields.push(`${key}.x`, `${key}.y`);
            } else {
                fields.push(key);
            }
        }
        return fields;
    }

    private formatValue(value: unknown): string {
        if (value === undefined) return '—';
        if (value === null) return 'null';
        if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(2);
        if (typeof value === 'boolean') return value ? '✓' : '✗';
        if (typeof value === 'string') return value;
        if (Array.isArray(value)) return `[${value.length}]`;
        if (value instanceof Set) return `Set(${value.size})`;
        if (value instanceof Map) return `Map(${value.size})`;
        return String(value);
    }
}
