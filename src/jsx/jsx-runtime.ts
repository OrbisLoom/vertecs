import { Component } from '../core/Component';
import type { ComponentClass } from '../core/types';
import { instantiateComponent } from './component';
import {
    isComponentBlueprint,
    isComponentTag,
    isEntityBlueprint,
    type BlueprintChild,
    type BlueprintNode,
    type ComponentBlueprint,
    type EntityBlueprint,
    type EntityProps,
} from './types';

export const Fragment = Symbol.for('vertecs.jsx.fragment');

function flattenChildren(input: BlueprintChild, out: (EntityBlueprint | ComponentBlueprint)[]): void {
    if (input === null || input === undefined || typeof input === 'boolean') return;
    if (Array.isArray(input)) {
        for (const item of input) flattenChildren(item, out);
        return;
    }
    if (isEntityBlueprint(input) || isComponentBlueprint(input)) {
        out.push(input);
        return;
    }
    throw new Error(
        `[Vertecs JSX] Invalid child inside <entity> or Fragment: expected an <entity> or Component blueprint, got ${typeof input}.`,
    );
}

function isComponentSubclass(value: unknown): value is ComponentClass<Component> {
    return typeof value === 'function' && value.prototype instanceof Component;
}

type JsxType =
    | 'entity'
    | typeof Fragment
    | ComponentClass<Component>
    | ((props: Record<string, unknown>) => BlueprintNode);

/**
 * Zero-dependency JSX factory (`jsxImportSource: "vertecs"`).
 *
 * Distinguishes Entity (E) vs Component (C):
 * - `<entity>...</entity>` -> `EntityBlueprint` (container for Components and child Entities)
 * - `<c.Foo ... />` or `<FooComponent ... />` -> `ComponentBlueprint` (leaf data only, no children)
 * - `<MyPrefab ... />` -> invokes function component returning `EntityBlueprint | ComponentBlueprint | BlueprintChild[]`
 * - `<>...</>` -> flattened array of blueprints (useful for component mixins or multi-entity groups)
 */
export function jsx(
    type: JsxType,
    rawProps: Record<string, unknown> | null,
    key?: string | number,
): BlueprintNode {
    const props = rawProps ?? {};

    // 1. Fragment: flatten children (supports both Component mixins and multi-Entity lists)
    if (type === Fragment) {
        const flat: (EntityBlueprint | ComponentBlueprint)[] = [];
        flattenChildren(props.children as BlueprintChild, flat);
        return flat;
    }

    // 2. Intrinsic <entity> (E)
    if (type === 'entity') {
        const flat: (EntityBlueprint | ComponentBlueprint)[] = [];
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
            } else {
                childEntities.push(child);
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

    // 3. Branded ComponentTag (<c.Health ... />) (C)
    if (isComponentTag(type)) {
        return type(props as Record<string, unknown> & { children?: never });
    }

    // 4. Direct Component subclass (<HealthComponent ... />) (C)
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

    // 5. Function Prefab / Component-Group (<Settler ... /> or <Movable ... />)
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

    /** Allows direct `<SomeComponent ... />` class usage when it extends `Component` */
    export type ElementClass = Component;

    /** Standard children attribute for `<entity>` and Prefab function components */
    export interface ElementChildrenAttribute {
        children: {};
    }

    /** Allow `key` on any intrinsic, prefab, or component tag */
    export interface IntrinsicAttributes {
        key?: string | number;
    }

    /** Built-in intrinsic elements: `<entity>` is always an Entity (E) */
    export interface IntrinsicElements {
        entity: EntityProps;
    }
}
