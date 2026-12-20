import type { Component } from '../core/Component';
import type { Entity } from '../core/Entity';
import type { ComponentClass } from '../core/types';

/**
 * Open structural contract for non-EC JSX nodes (e.g., UI `UINodeDef`) so `jsx/`
 * stays 100% decoupled from `ui/` while supporting unified TSX trees.
 */
export interface CustomBlueprintNode {
    readonly type: string;
}

/** Brand symbol attached to ComponentTag functions created by component() / components() */
export const COMPONENT_TAG = Symbol.for('vertecs.jsx.componentTag');

/**
 * Pure declarative blueprint for a single ECS Component (C).
 * Produced by `<c.Health ... />` or `<Health ... />`.
 * Cannot contain children and cannot be spawned directly without an `<entity>`.
 */
export interface ComponentBlueprint<T extends Component = Component> {
    readonly $$kind: 'component';
    readonly ctor: ComponentClass<T>;
    readonly props: Record<string, unknown>;
    readonly create: (props: Record<string, unknown>) => T;
    readonly patch?: (
        instance: Component,
        nextProps: Record<string, unknown>,
        prevProps: Record<string, unknown>,
    ) => void;
}

/**
 * Pure declarative blueprint for an ECS Entity (E).
 * Produced by `<entity ...>...</entity>` or a Prefab function returning `<entity>`.
 */
export interface EntityBlueprint {
    readonly $$kind: 'entity';
    readonly key?: string | number;
    readonly name?: string;
    readonly tags?: readonly string[];
    readonly active?: boolean;
    readonly ref?: (entity: Entity) => void;
    readonly components: readonly ComponentBlueprint[];
    readonly children: readonly EntityBlueprint[];
}

/** Allowed children inside `<entity>` or `<>Fragment</>` */
export type BlueprintChild =
    | BlueprintNode
    | readonly BlueprintChild[]
    | boolean
    | null
    | undefined;

/** Any valid node returned by a TSX expression in Vertecs (EC blueprints or custom/UI node trees) */
export type BlueprintNode = EntityBlueprint | ComponentBlueprint | CustomBlueprintNode | readonly BlueprintChild[];

/** Props accepted by the intrinsic `<entity>` tag */
export interface EntityProps {
    key?: string | number;
    name?: string;
    tags?: readonly string[];
    active?: boolean;
    ref?: (entity: Entity) => void;
    children?: BlueprintChild;
}

/**
 * A strongly-typed TSX component tag created by `component()` / `components()`.
 * Explicitly forbids `children` at both compile time and runtime so E and C are never confused.
 */
export interface ComponentTag<
    T extends Component = Component,
    P extends object = Record<string, unknown>,
> {
    (props: P & { children?: never }): ComponentBlueprint<T>;
    readonly [COMPONENT_TAG]: true;
    readonly ctor: ComponentClass<T>;
    readonly displayName: string;
}

/** Helper to check if a value is an EntityBlueprint */
export function isEntityBlueprint(value: unknown): value is EntityBlueprint {
    return typeof value === 'object' && value !== null && (value as EntityBlueprint).$$kind === 'entity';
}

/** Helper to check if a value is a ComponentBlueprint */
export function isComponentBlueprint(value: unknown): value is ComponentBlueprint {
    return typeof value === 'object' && value !== null && (value as ComponentBlueprint).$$kind === 'component';
}

/** Helper to check if a function is a branded ComponentTag */
export function isComponentTag(value: unknown): value is ComponentTag {
    return typeof value === 'function' && (value as unknown as Record<symbol, unknown>)[COMPONENT_TAG] === true;
}
