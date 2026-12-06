import { Component } from '../core/Component';
import { DEFINED_COMPONENT } from '../core/defineComponent';
import type { ComponentClass } from '../core/types';
import { Transform2D } from '../components/Transform2D';
import { Transform3D } from '../components/Transform3D';
import { Camera3D } from '../components/Camera3D';
import { CameraComponent } from '../components/Camera';
import { SpriteComponent } from '../components/Sprite';
import { TextComponent } from '../components/TextComponent';
import { UINodeComponent } from '../components/UINode';
import { UILayoutComponent } from '../components/UILayout';
import { UIAnchorComponent } from '../components/UIAnchor';
import { UIStyleComponent } from '../components/UIStyle';
import { UITextComponent } from '../components/UIText';
import { UIImageComponent } from '../components/UIImage';
import { UIButtonComponent } from '../components/UIButton';
import { UIInteractComponent } from '../components/UIInteract';
import {
    COMPONENT_TAG,
    type ComponentBlueprint,
    type ComponentTag,
} from './types';

type NonFunctionKeys<T> = {
    [K in keyof T]: T[K] extends (...args: never[]) => unknown ? never : K;
}[keyof T];

/** Writable data fields on a Component instance (excluding methods, entityId, and compile-time __jsxProps) */
export type ComponentDataProps<T extends Component> = Partial<
    Omit<Pick<T, NonFunctionKeys<T>>, 'entityId' | '__jsxProps'>
>;

/**
 * Infer ergonomic TSX props from any Component constructor:
 * - Options-object constructor `constructor(options: Opts)` -> `Opts`
 * - Zero-arg or positional constructor -> `Partial<DataFields>`
 */
export type InferComponentProps<C extends ComponentClass<Component>> =
    ConstructorParameters<C> extends []
        ? ComponentDataProps<InstanceType<C>>
        : ConstructorParameters<C> extends [infer First, ...unknown[]]
            ? NonNullable<First> extends object
                ? NonNullable<First> extends readonly unknown[]
                    ? ComponentDataProps<InstanceType<C>>
                    : NonNullable<First>
                : ComponentDataProps<InstanceType<C>>
            : ComponentDataProps<InstanceType<C>>;

/** Detect whether a class declares an explicit constructor with parameters */
const hasConstructorParamsCache = new WeakMap<Function, boolean>();

function hasExplicitConstructorParams(ctor: Function): boolean {
    const cached = hasConstructorParamsCache.get(ctor);
    if (cached !== undefined) return cached;
    const src = Function.prototype.toString.call(ctor);
    const match = /\bconstructor\s*\(([^)]*)\)/.exec(src);
    const result = match !== null && match[1].trim().length > 0;
    hasConstructorParamsCache.set(ctor, result);
    return result;
}

/**
 * Instantiate any Component class from a named props object:
 * 1. Explicit options-object constructor -> `new ctor(props)`
 * 2. Positional-arg constructor (detected if `props` reference lands verbatim on a field) -> `Object.assign(new ctor(), props)`
 * 3. Zero-arg class -> `Object.assign(new ctor(), props)`
 */
export function instantiateComponent<T extends Component>(
    ctor: ComponentClass<T>,
    props: Record<string, unknown>,
): T {
    if ((ctor as unknown as Record<symbol, unknown>)[DEFINED_COMPONENT] === true) {
        return new (ctor as new (arg?: unknown) => T)(props);
    }

    const keys = Object.keys(props);
    if (keys.length === 0) {
        return new (ctor as new (arg?: unknown) => T)(hasExplicitConstructorParams(ctor) ? {} : undefined);
    }

    if (hasExplicitConstructorParams(ctor)) {
        const inst = new (ctor as new (arg: unknown) => T)(props);
        // Guard against positional constructors like `constructor(public x = 0, public y = 0)`
        // or wrappers like `this.position = new Vec3(x, y, z)` where `props` leaks into a field.
        let leaked = false;
        for (const v of Object.values(inst as unknown as Record<string, unknown>)) {
            if (v === props) { leaked = true; break; }
            if (v !== null && typeof v === 'object' && Object.values(v as Record<string, unknown>).includes(props)) {
                leaked = true;
                break;
            }
        }
        if (!leaked) {
            return inst;
        }
    }

    const inst = new (ctor as new () => T)();
    const target = inst as unknown as Record<string, unknown>;
    for (const k of keys) {
        if (k === 'entityId' || k === 'children') continue;
        if (typeof target[k] !== 'function') {
            target[k] = props[k];
        }
    }
    return inst;
}

/** Shallow equality helper for default component patching */
export function shallowEqualProps(
    a: Record<string, unknown>,
    b: Record<string, unknown>,
): boolean {
    if (a === b) return true;
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
        if (!Object.is(a[k], b[k])) return false;
    }
    return true;
}

/**
 * Wrap any ECS `Component` subclass into a strongly-typed TSX component tag (`<c.Health ... />`).
 *
 * - Default overload: `component(Health)` infers props automatically.
 * - Custom overload: `component(Transform2D, factory, patch?)` provides custom creation & fast in-place patching.
 */
export function component<
    T extends Component,
    P extends object,
>(
    ctor: ComponentClass<T>,
    factory: (props: P) => T,
    patch?: (instance: T, nextProps: P, prevProps: P) => void,
): ComponentTag<T, P>;
export function component<C extends ComponentClass<Component>>(
    ctor: C,
): ComponentTag<InstanceType<C>, InferComponentProps<C>>;
export function component<
    T extends Component,
    P extends object = Record<string, unknown>,
>(
    ctor: ComponentClass<T>,
    factory?: (props: P) => T,
    patch?: (instance: T, nextProps: P, prevProps: P) => void,
): ComponentTag<T, P> {
    const createFn = factory
        ? (props: Record<string, unknown>) => factory(props as P)
        : (props: Record<string, unknown>) => instantiateComponent(ctor, props);
    const patchFn = patch
        ? (inst: Component, next: Record<string, unknown>, prev: Record<string, unknown>) =>
            patch(inst as T, next as P, prev as P)
        : undefined;

    const tag = ((rawProps: (P & { children?: never }) | undefined): ComponentBlueprint<T> => {
        const propsObj = (rawProps ?? {}) as Record<string, unknown>;
        if (propsObj.children !== undefined) {
            throw new Error(
                `[Vertecs JSX] Component <${ctor.name}> cannot have children. Place components inside <entity>...</entity>.`,
            );
        }
        const cleanProps: Record<string, unknown> = { ...propsObj };
        delete cleanProps.children;
        return {
            $$kind: 'component',
            ctor,
            props: cleanProps,
            create: createFn,
            patch: patchFn,
        };
    }) as ComponentTag<T, P>;

    Object.defineProperty(tag, COMPONENT_TAG, { value: true, enumerable: false });
    Object.defineProperty(tag, 'ctor', { value: ctor, enumerable: false });
    Object.defineProperty(tag, 'displayName', { value: ctor.name || 'Component', enumerable: false });
    return tag;
}

/**
 * Batch-create a typed component catalog (`const c = components({ Health, Velocity })`)
 * for unambiguous `<c.Health ... />` authoring in TSX.
 */
export function components<M extends Record<string, ComponentClass<Component>>>(
    map: M,
): { [K in keyof M]: ComponentTag<InstanceType<M[K]>, InferComponentProps<M[K]>> } {
    const out: Record<string, unknown> = {};
    for (const [name, ctor] of Object.entries(map)) {
        out[name] = component(ctor);
    }
    return out as { [K in keyof M]: ComponentTag<InstanceType<M[K]>, InferComponentProps<M[K]>> };
}

/** Ergonomic props for built-in `<c.Transform2D ... />` */
export interface Transform2DProps {
    x?: number;
    y?: number;
    rotation?: number;
    scaleX?: number;
    scaleY?: number;
}

const Transform2DTag = component<Transform2D, Transform2DProps>(
    Transform2D,
    (p) => {
        const t = new Transform2D();
        if (p.x !== undefined || p.y !== undefined) t.position.set(p.x ?? 0, p.y ?? 0);
        if (p.rotation !== undefined) t.rotation = p.rotation;
        if (p.scaleX !== undefined || p.scaleY !== undefined) t.scale.set(p.scaleX ?? 1, p.scaleY ?? 1);
        return t;
    },
    (inst, next, prev) => {
        let changed = false;
        if (next.x !== prev.x || next.y !== prev.y) {
            inst.position.set(next.x ?? 0, next.y ?? 0);
            changed = true;
        }
        if (next.rotation !== prev.rotation) {
            inst.rotation = next.rotation ?? 0;
            changed = true;
        }
        if (next.scaleX !== prev.scaleX || next.scaleY !== prev.scaleY) {
            inst.scale.set(next.scaleX ?? 1, next.scaleY ?? 1);
            changed = true;
        }
        if (changed) inst.dirty = true;
    },
);

/**
 * Built-in Vertecs engine component namespace for TSX (`<c.Transform2D x={10} y={20} />`).
 * Games can extend it via `{ ...c, ...components({ Health, Inventory }) }`.
 */
export const c = {
    Transform2D: Transform2DTag,
    ...components({
        Transform3D,
        Camera3D,
        Camera: CameraComponent,
        Sprite: SpriteComponent,
        Text: TextComponent,
        UINode: UINodeComponent,
        UILayout: UILayoutComponent,
        UIAnchor: UIAnchorComponent,
        UIStyle: UIStyleComponent,
        UIText: UITextComponent,
        UIImage: UIImageComponent,
        UIButton: UIButtonComponent,
        UIInteract: UIInteractComponent,
    }),
};
