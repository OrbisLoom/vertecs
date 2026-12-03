import type { Component } from '../core/Component';
import type { Entity } from '../core/Entity';
import type { ComponentClass, EntityId } from '../core/types';
import type { World } from '../core/World';
import { Transform2D } from '../components/Transform2D';
import { UINodeComponent } from '../components/UINode';
import { shallowEqualProps } from './component';
import {
    isComponentBlueprint,
    isEntityBlueprint,
    type BlueprintChild,
    type BlueprintNode,
    type ComponentBlueprint,
    type EntityBlueprint,
} from './types';

export interface SpawnOptions {
    /** Optional parent entity to link spawned root entity/entities under */
    parent?: Entity | null;
    /** Optional custom hierarchy linker called when a child entity is attached */
    onLinkChild?: (parent: Entity, child: Entity) => void;
    /** Optional custom hierarchy unlinker called when a child entity is detached */
    onUnlinkChild?: (parent: Entity, child: Entity) => void;
}

export interface MountedEntity {
    /** Current root Entity instance */
    readonly entity: Entity;
    /** Incrementally reconcile the mounted Entity tree against a new `<entity>` blueprint */
    update(next: BlueprintNode): Entity;
    /** Destroy the entire mounted Entity subtree */
    destroy(): void;
}

interface MountedNode {
    entity: Entity;
    blueprint: EntityBlueprint;
    children: MountedNode[];
}

function linkHierarchy(parent: Entity, child: Entity, options?: SpawnOptions): void {
    const parentUi = parent.getComponent(UINodeComponent);
    const childUi = child.getComponent(UINodeComponent);
    if (parentUi && childUi) {
        childUi.parentId = parent.id;
        parentUi.addChild(child.id);
    } else {
        const parentT = parent.getComponent(Transform2D);
        const childT = child.getComponent(Transform2D);
        if (parentT && childT) {
            childT.parentId = parent.id;
            parentT.addChild(child.id);
            childT.dirty = true;
        }
    }
    options?.onLinkChild?.(parent, child);
}

function unlinkHierarchy(parent: Entity, child: Entity, options?: SpawnOptions): void {
    const parentUi = parent.getComponent(UINodeComponent);
    const childUi = child.getComponent(UINodeComponent);
    if (parentUi && childUi && childUi.parentId === parent.id) {
        parentUi.removeChild(child.id);
        childUi.parentId = null;
    }
    const parentT = parent.getComponent(Transform2D);
    const childT = child.getComponent(Transform2D);
    if (parentT && childT && childT.parentId === parent.id) {
        parentT.removeChild(child.id);
        childT.parentId = null;
        childT.dirty = true;
    }
    options?.onUnlinkChild?.(parent, child);
}

function syncChildOrder(parent: Entity, orderedChildIds: EntityId[]): void {
    const ui = parent.getComponent(UINodeComponent);
    if (ui) {
        const current = ui.childrenIds;
        const set = new Set(orderedChildIds);
        const extras = current.filter((id) => !set.has(id));
        const nextOrder = [...extras, ...orderedChildIds.filter((id) => current.includes(id))];
        if (nextOrder.length === current.length && nextOrder.some((id, i) => current[i] !== id)) {
            current.splice(0, current.length, ...nextOrder);
            ui._layoutDirty = true;
            ui._measureDirty = true;
        }
        return;
    }
    const t = parent.getComponent(Transform2D);
    if (t) {
        const current = t.childrenIds;
        const set = new Set(orderedChildIds);
        const extras = current.filter((id) => !set.has(id));
        const nextOrder = [...extras, ...orderedChildIds.filter((id) => current.includes(id))];
        if (nextOrder.length === current.length && nextOrder.some((id, i) => current[i] !== id)) {
            current.splice(0, current.length, ...nextOrder);
            t.dirty = true;
        }
    }
}

function assertEntityBlueprint(node: unknown, fnName: string): EntityBlueprint {
    if (isEntityBlueprint(node)) return node;
    if (isComponentBlueprint(node)) {
        throw new Error(
            `[Vertecs JSX] ${fnName}() expects an <entity> blueprint, received bare component <${node.ctor.name}>. Wrap it in <entity>...</entity>.`,
        );
    }
    if (Array.isArray(node)) {
        throw new Error(
            `[Vertecs JSX] ${fnName}() expects a single <entity> blueprint, received a Fragment/array. Use spawnAll() for multiple entities.`,
        );
    }
    throw new Error(`[Vertecs JSX] ${fnName}() expects an <entity> blueprint.`);
}

function collectEntityBlueprints(input: BlueprintChild, out: EntityBlueprint[]): void {
    if (input === null || input === undefined || typeof input === 'boolean') return;
    if (Array.isArray(input)) {
        for (const item of input) collectEntityBlueprints(item, out);
        return;
    }
    if (isEntityBlueprint(input)) {
        out.push(input);
        return;
    }
    if (isComponentBlueprint(input)) {
        throw new Error(
            `[Vertecs JSX] spawnAll() received bare component <${input.ctor.name}>. Wrap components inside <entity>...</entity>.`,
        );
    }
}

function spawnMountedNode(
    world: World,
    bp: EntityBlueprint,
    parent: Entity | null,
    options?: SpawnOptions,
): MountedNode {
    const entity = world.createEntity(bp.name ?? '');
    if (bp.active !== undefined) entity.active = bp.active;
    if (bp.tags) {
        for (const tag of bp.tags) entity.addTag(tag);
    }
    for (const compBp of bp.components) {
        entity.addComponent(compBp.create(compBp.props));
    }
    if (parent) {
        linkHierarchy(parent, entity, options);
    }

    const childNodes: MountedNode[] = [];
    for (const childBp of bp.children) {
        childNodes.push(spawnMountedNode(world, childBp, entity, options));
    }

    bp.ref?.(entity);
    return { entity, blueprint: bp, children: childNodes };
}

function destroyMountedNode(
    world: World,
    node: MountedNode,
    parent: Entity | null,
    options?: SpawnOptions,
): void {
    for (const child of node.children) {
        destroyMountedNode(world, child, node.entity, options);
    }
    if (parent) {
        unlinkHierarchy(parent, node.entity, options);
    }
    node.entity.active = false;
    world.destroyEntity(node.entity.id);
}

function patchComponentInPlace(
    entity: Entity,
    instance: Component,
    prevBp: ComponentBlueprint,
    nextBp: ComponentBlueprint,
): void {
    if (nextBp.patch) {
        nextBp.patch(instance, nextBp.props, prevBp.props);
        return;
    }
    if (shallowEqualProps(prevBp.props, nextBp.props)) return;

    const target = instance as unknown as Record<string, unknown>;
    const nextProps = nextBp.props;
    const prevProps = prevBp.props;
    const allKeys = new Set([...Object.keys(prevProps), ...Object.keys(nextProps)]);

    // Check if every changed key corresponds directly to a writable non-function field
    let canDirectPatch = true;
    for (const k of allKeys) {
        if (k === 'entityId' || k === 'children') continue;
        if (Object.is(prevProps[k], nextProps[k])) continue;
        if (!(k in target) || typeof target[k] === 'function') {
            canDirectPatch = false;
            break;
        }
    }

    if (canDirectPatch) {
        for (const k of allKeys) {
            if (k === 'entityId' || k === 'children') continue;
            if (!Object.is(prevProps[k], nextProps[k])) {
                target[k] = nextProps[k];
            }
        }
        return;
    }

    // Fallback for option-transforming constructors: cleanly replace component instance
    entity.removeComponent(nextBp.ctor);
    entity.addComponent(nextBp.create(nextProps));
}

function reconcileNode(
    world: World,
    node: MountedNode,
    nextBp: EntityBlueprint,
    parent: Entity | null,
    options?: SpawnOptions,
): MountedNode {
    const prevBp = node.blueprint;

    // Different explicit key -> replace whole entity subtree
    if (prevBp.key !== nextBp.key) {
        destroyMountedNode(world, node, parent, options);
        return spawnMountedNode(world, nextBp, parent, options);
    }

    const entity = node.entity;
    if ((nextBp.name ?? '') !== entity.name) {
        entity.name = nextBp.name ?? '';
    }
    const nextActive = nextBp.active ?? true;
    if (entity.active !== nextActive) {
        entity.active = nextActive;
    }

    // Sync tags
    const prevTags = new Set(prevBp.tags ?? []);
    const nextTags = new Set(nextBp.tags ?? []);
    for (const t of prevTags) {
        if (!nextTags.has(t)) entity.removeTag(t);
    }
    for (const t of nextTags) {
        if (!prevTags.has(t)) entity.addTag(t);
    }

    // Sync components (remove -> patch -> add)
    const prevCompMap = new Map<ComponentClass, ComponentBlueprint>();
    for (const c of prevBp.components) prevCompMap.set(c.ctor, c);
    const nextCompMap = new Map<ComponentClass, ComponentBlueprint>();
    for (const c of nextBp.components) nextCompMap.set(c.ctor, c);

    for (const [ctor] of prevCompMap) {
        if (!nextCompMap.has(ctor)) {
            entity.removeComponent(ctor);
        }
    }
    for (const nextComp of nextBp.components) {
        const prevComp = prevCompMap.get(nextComp.ctor);
        if (!prevComp) {
            entity.addComponent(nextComp.create(nextComp.props));
        } else {
            const inst = entity.getComponent(nextComp.ctor);
            if (inst) {
                patchComponentInPlace(entity, inst, prevComp, nextComp);
            } else {
                entity.addComponent(nextComp.create(nextComp.props));
            }
        }
    }

    // Reconcile child entities (keyed by key, positional for unkeyed)
    const oldKeyed = new Map<string | number, MountedNode>();
    const oldUnkeyed: MountedNode[] = [];
    for (const childNode of node.children) {
        if (childNode.blueprint.key !== undefined) {
            oldKeyed.set(childNode.blueprint.key, childNode);
        } else {
            oldUnkeyed.push(childNode);
        }
    }

    const nextChildren: MountedNode[] = [];
    const used = new Set<MountedNode>();
    let unkeyedCursor = 0;

    for (const childBp of nextBp.children) {
        let matched: MountedNode | undefined;
        if (childBp.key !== undefined) {
            matched = oldKeyed.get(childBp.key);
            if (matched) oldKeyed.delete(childBp.key);
        } else if (unkeyedCursor < oldUnkeyed.length) {
            matched = oldUnkeyed[unkeyedCursor++];
        }

        if (matched) {
            used.add(matched);
            nextChildren.push(reconcileNode(world, matched, childBp, entity, options));
        } else {
            nextChildren.push(spawnMountedNode(world, childBp, entity, options));
        }
    }

    // Tear down any unconsumed old children
    for (const oldChild of node.children) {
        if (!used.has(oldChild)) {
            destroyMountedNode(world, oldChild, entity, options);
        }
    }

    if (nextChildren.length > 0) {
        syncChildOrder(entity, nextChildren.map((c) => c.entity.id));
    }

    node.blueprint = nextBp;
    node.children = nextChildren;
    nextBp.ref?.(entity);
    return node;
}

/**
 * Spawn a single `<entity>` TSX blueprint into an ECS `World`.
 */
export function spawn(
    world: World,
    blueprint: BlueprintNode,
    options?: SpawnOptions,
): Entity {
    const bp = assertEntityBlueprint(blueprint, 'spawn');
    return spawnMountedNode(world, bp, options?.parent ?? null, options).entity;
}

/**
 * Spawn a single `<entity>` or a `<>Fragment</>` / array of `<entity>` blueprints into an ECS `World`.
 */
export function spawnAll(
    world: World,
    blueprint: BlueprintNode,
    options?: SpawnOptions,
): Entity[] {
    const list: EntityBlueprint[] = [];
    collectEntityBlueprints(blueprint, list);
    const parent = options?.parent ?? null;
    return list.map((bp) => spawnMountedNode(world, bp, parent, options).entity);
}

/**
 * Mount a reactive `<entity>` blueprint tree into `World` with incremental `update(next)` reconciliation.
 * Preserves entity IDs across updates by `key` (or position) and adds/patches/removes Components cleanly.
 */
export function mountEntity(
    world: World,
    blueprint: BlueprintNode,
    options?: SpawnOptions,
): MountedEntity {
    const rootBp = assertEntityBlueprint(blueprint, 'mountEntity');
    const parent = options?.parent ?? null;
    let current = spawnMountedNode(world, rootBp, parent, options);
    let destroyed = false;

    return {
        get entity(): Entity {
            return current.entity;
        },
        update(next: BlueprintNode): Entity {
            if (destroyed) {
                throw new Error('[Vertecs JSX] Cannot update a destroyed MountedEntity.');
            }
            const nextBp = assertEntityBlueprint(next, 'mountEntity.update');
            current = reconcileNode(world, current, nextBp, parent, options);
            return current.entity;
        },
        destroy(): void {
            if (destroyed) return;
            destroyed = true;
            destroyMountedNode(world, current, parent, options);
        },
    };
}
