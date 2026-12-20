import { Component } from './core/Component';
import type { ComponentClass } from './core/types';
import {
    createUIElement,
    isUIIntrinsicTag,
    isUINodeDef,
    type UIButtonJsxProps,
    type UIImageJsxProps,
    type UIIntrinsicTag,
    type UIPanelJsxProps,
    type UITextJsxProps,
} from './ui/jsx';
import type { UINodeDef } from './ui/UIDef';
import { instantiateComponent } from './jsx/component';
import {
    isComponentBlueprint,
    isComponentTag,
    isEntityBlueprint,
    type BlueprintChild,
    type BlueprintNode,
    type ComponentBlueprint,
    type EntityBlueprint,
    type EntityProps,
} from './jsx/types';

export const Fragment = Symbol.for('vertecs.jsx.fragment');

function flattenChildren(input: unknown, out: (EntityBlueprint | ComponentBlueprint | UINodeDef)[]): void {
    if (input === null || input === undefined || typeof input === 'boolean' || input === '') return;
    if (Array.isArray(input)) {
        for (const item of input) flattenChildren(item, out);
        return;
    }
    if (isEntityBlueprint(input) || isComponentBlueprint(input) || isUINodeDef(input)) {
        out.push(input);
        return;
    }
    throw new Error(
        `[Vertecs JSX] Invalid child inside <entity> or Fragment: expected an <entity>, Component, or UI node, got ${typeof input}.`,
    );
}

function isComponentSubclass(value: unknown): value is ComponentClass<Component> {
    return typeof value === 'function' && value.prototype instanceof Component;
}

type JsxType =
    | 'entity'
    | UIIntrinsicTag
    | typeof Fragment
    | ComponentClass<Component>
    | ((props: Record<string, unknown>) => BlueprintNode);

/**
 * Zero-dependency JSX factory (`jsxImportSource: "vertecs"`).
 *
 * Unified runtime for BOTH EC blueprints and declarative UI trees:
 * - `<entity>...</entity>` -> `EntityBlueprint` (E)
 * - `<c.Foo ... />` or `<FooComponent ... />` -> `ComponentBlueprint` (C, leaf only)
 * - `<panel> / <hbox> / <vbox> / <text> / <image> / <button>` -> `UINodeDef` (UI)
 * - `<MyPrefab ... />` / `<MyWidget ... />` -> function component composition
 * - `<>...</>` -> flattened array
 */
export function jsx(
    type: JsxType,
    rawProps: Record<string, unknown> | null,
    key?: string | number,
): BlueprintNode {
    const props = rawProps ?? {};

    // 1. Fragment: flatten children (supports Component mixins, multi-Entity lists, or UI child lists)
    if (type === Fragment) {
        const flat: (EntityBlueprint | ComponentBlueprint | UINodeDef)[] = [];
        flattenChildren(props.children, flat);
        return flat as BlueprintNode;
    }

    // 2. UI intrinsic tags (<panel>, <hbox>, <vbox>, <text>, <image>, <button>)
    if (isUIIntrinsicTag(type)) {
        return createUIElement(type, props, key);
    }

    // 3. Intrinsic <entity> (E)
    if (type === 'entity') {
        const flat: (EntityBlueprint | ComponentBlueprint | UINodeDef)[] = [];
        flattenChildren(props.children as BlueprintChild, flat);

        const comps: ComponentBlueprint[] = [];
        const childEntities: EntityBlueprint[] = [];
        const seenCtors = new Set<ComponentClass>();

        for (const child of flat) {
            if (isComponentBlueprint(child)) {
                if (seenCtors.has(child.ctor)) {
                    throw new Error(
                        `[Vertecs JSX] Duplicate component <${child.ctor.name}> on entity "${String(props.name ?? '')}".`,
                    );
                }
                seenCtors.add(child.ctor);
                comps.push(child);
            } else if (isEntityBlueprint(child)) {
                childEntities.push(child);
            } else {
                throw new Error(
                    `[Vertecs JSX] UI node <${child.type}> cannot be placed directly inside <entity>. Render UI trees via mountUI() / buildUI().`,
                );
            }
        }

        const resolvedKey = key !== undefined ? key : (props.key as string | number | undefined);
        return {
            $$kind: 'entity',
            key: resolvedKey,
            name: props.name as string | undefined,
            tags: props.tags as readonly string[] | undefined,
            active: props.active as boolean | undefined,
            ref: props.ref as EntityProps['ref'],
            components: comps,
            children: childEntities,
        };
    }

    // 4. Branded ComponentTag (<c.Health ... />) (C)
    if (isComponentTag(type)) {
        return type(props as Record<string, unknown> & { children?: never });
    }

    // 5. Direct Component subclass (<HealthComponent ... />) (C)
    if (isComponentSubclass(type)) {
        if (props.children !== undefined) {
            throw new Error(
                `[Vertecs JSX] Component <${type.name}> cannot have children. Place components inside <entity>...</entity>.`,
            );
        }
        const cleanProps = { ...props };
        delete cleanProps.children;
        return {
            $$kind: 'component',
            ctor: type,
            props: cleanProps,
            create: (p) => instantiateComponent(type, p),
        };
    }

    // 6. Function Prefab / Component-Group / UI Widget
    if (typeof type === 'function') {
        const nextProps = key !== undefined ? { ...props, key } : props;
        return type(nextProps);
    }

    throw new Error(`[Vertecs JSX] Unsupported JSX element type: ${String(type)}`);
}

export const jsxs = jsx;

/** Dev-mode JSX factory (used by Vite dev server via vertecs/jsx-dev-runtime) */
export function jsxDEV(
    type: JsxType,
    props: Record<string, unknown> | null,
    key?: string | number,
): BlueprintNode {
    return jsx(type, props, key);
}

export namespace JSX {
    /** Any valid TSX expression result in Vertecs */
    export type Element = BlueprintNode;

    /** Allows direct `<SomeComponent ... />` class usage when it extends `Component` or comes from `defineComponent()` */
    export type ElementClass = Component;

    /** Reads compile-time JSX prop contracts from `Component['__jsxProps']` so zero registration is needed */
    export interface ElementAttributesProperty {
        __jsxProps: {};
    }

    /** Standard children attribute for `<entity>`, UI tags, and function components */
    export interface ElementChildrenAttribute {
        children: {};
    }

    /** Allow `key` on any intrinsic, prefab, UI widget, or component tag */
    export interface IntrinsicAttributes {
        key?: string | number;
    }

    /** Built-in intrinsic elements: `<entity>` for EC + `<panel/hbox/vbox/text/image/button>` for UI */
    export interface IntrinsicElements {
        entity: EntityProps;
        panel: UIPanelJsxProps;
        hbox: UIPanelJsxProps;
        vbox: UIPanelJsxProps;
        text: UITextJsxProps;
        image: UIImageJsxProps;
        button: UIButtonJsxProps;
    }
}
