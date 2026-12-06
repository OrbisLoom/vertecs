import { describe, it, expect } from 'vitest';
import {
    World,
    Component,
    defineComponent,
    Transform3D,
    Camera3D,
    Entity,
    c as engineC,
    component,
    components,
    spawn,
    spawnAll,
    mountEntity,
    type BlueprintNode,
} from '@orbisloom/vertecs';
import { Transform2D } from '@orbisloom/vertecs/components/Transform2D';
import { CameraComponent } from '@orbisloom/vertecs/components/Camera';

// 1. Options-object component
class Health extends Component {
    current: number;
    max: number;
    constructor(opts: { current: number; max?: number }) {
        super();
        this.current = opts.current;
        this.max = opts.max ?? opts.current;
    }
}

// 2. Positional-default component
class Velocity extends Component {
    constructor(public vx = 0, public vy = 0) {
        super();
    }
}

// 3. Zero-arg component with fields
class Shield extends Component {
    amount = 0;
}

// 4. Tag-like empty component
class Selectable extends Component {}

// Game-level typed component catalog extending Vertecs built-in `c`
const c = {
    ...engineC,
    ...components({ Health, Velocity, Shield, Selectable }),
};

// Reusable Component Mixin (Fragment of Components)
function Movable({ x, y, vx = 0, vy = 0 }: { x: number; y: number; vx?: number; vy?: number }) {
    return (
        <>
            <c.Transform2D x={x} y={y} />
            <c.Velocity vx={vx} vy={vy} />
        </>
    );
}

// Reusable Entity Prefab
interface UnitProps {
    key?: string;
    name: string;
    x: number;
    y: number;
    hp: number;
    shield?: number;
    isPlayer?: boolean;
}

function Unit({ key, name, x, y, hp, shield = 0, isPlayer = false }: UnitProps) {
    return (
        <entity key={key} name={name} tags={isPlayer ? ['unit', 'player'] : ['unit']}>
            <Movable x={x} y={y} vx={1} vy={0} />
            <c.Health current={hp} max={100} />
            {shield > 0 && <c.Shield amount={shield} />}
            {isPlayer && <c.Selectable />}
        </entity>
    );
}

describe('Vertecs EC TSX runtime', () => {
    it('spawns <entity> with c.Component namespace, mixins, conditional components, and nested hierarchy', () => {
        const world = new World();
        let capturedRoot: Entity | null = null;

        const root = spawn(
            world,
            <entity
                name="flagship"
                tags={['ship', 'friendly']}
                ref={(e) => { capturedRoot = e; }}
            >
                <c.Transform2D x={100} y={40} rotation={0.5} />
                <c.Health current={250} max={300} />
                <Unit name="captain" x={2} y={-1} hp={90} shield={25} isPlayer />
                <Unit name="lookout" x={-3} y={4} hp={75} />
            </entity>,
        );

        expect(capturedRoot).toBe(root);
        expect(root.name).toBe('flagship');
        expect(root.hasTag('ship')).toBe(true);
        expect(root.hasTag('friendly')).toBe(true);

        const rootT = root.getComponent(Transform2D)!;
        expect(rootT.position.x).toBe(100);
        expect(rootT.position.y).toBe(40);
        expect(rootT.rotation).toBe(0.5);
        expect(rootT.childrenIds.length).toBe(2);

        const rootHp = root.getComponent(Health)!;
        expect(rootHp.current).toBe(250);
        expect(rootHp.max).toBe(300);

        const captain = world.findEntity('captain')!;
        expect(captain.getComponent(Transform2D)!.parentId).toBe(root.id);
        expect(captain.getComponent(Velocity)!.vx).toBe(1);
        expect(captain.getComponent(Shield)!.amount).toBe(25);
        expect(captain.hasComponent(Selectable)).toBe(true);

        const lookout = world.findEntity('lookout')!;
        expect(lookout.hasComponent(Shield)).toBe(false);
        expect(lookout.hasComponent(Selectable)).toBe(false);
    });

    it('supports direct <ComponentClass /> syntax alongside <c.Component /> (Plan 3 hybrid)', () => {
        const world = new World();

        const cam = spawn(
            world,
            <entity name="main-camera">
                <CameraComponent viewportWidth={1280} viewportHeight={720} zoom={1.5} />
                <Health current={50} max={50} />
                <c.Selectable />
            </entity>,
        );

        const camera = cam.getComponent(CameraComponent)!;
        expect(camera.viewportWidth).toBe(1280);
        expect(camera.viewportHeight).toBe(720);
        expect(camera.zoom).toBe(1.5);
        expect(cam.getComponent(Health)!.current).toBe(50);
        expect(cam.hasComponent(Selectable)).toBe(true);
    });

    it('spawns multi-entity Fragments via spawnAll()', () => {
        const world = new World();
        const spawned = spawnAll(
            world,
            <>
                <Unit name="a" x={1} y={2} hp={80} />
                <Unit name="b" x={3} y={4} hp={60} />
            </>,
        );
        expect(spawned.map((e) => e.name)).toEqual(['a', 'b']);
        expect(world.entityCount).toBe(2);
    });

    it('reconciles entities incrementally with mountEntity(): preserves keyed IDs, patches in place, adds/removes components & children', () => {
        const world = new World();

        const Squad = ({ members }: { members: { id: string; name: string; x: number; hp: number; shield?: number }[] }) => (
            <entity key="squad" name="squad" tags={['group']}>
                <c.Transform2D x={0} y={0} />
                {members.map((m) => (
                    <Unit key={m.id} name={m.name} x={m.x} y={0} hp={m.hp} shield={m.shield} />
                ))}
            </entity>
        );

        const mounted = mountEntity(
            world,
            <Squad
                members={[
                    { id: 'u1', name: 'Alice', x: 10, hp: 100, shield: 20 },
                    { id: 'u2', name: 'Bob', x: 20, hp: 80 },
                ]}
            />,
        );

        const alice1 = world.findEntity('Alice')!;
        const bob1 = world.findEntity('Bob')!;
        const aliceTransform = alice1.getComponent(Transform2D)!;
        const aliceHealth = alice1.getComponent(Health)!;

        // Reorder Bob before Alice, update Alice x/hp, drop Alice shield, add Charlie, keep exact Entity IDs
        mounted.update(
            <Squad
                members={[
                    { id: 'u2', name: 'Bob', x: 25, hp: 75, shield: 15 },
                    { id: 'u1', name: 'Alice', x: 15, hp: 65, shield: 0 },
                    { id: 'u3', name: 'Charlie', x: 30, hp: 90 },
                ]}
            />,
        );

        const alice2 = world.findEntity('Alice')!;
        const bob2 = world.findEntity('Bob')!;
        const charlie = world.findEntity('Charlie')!;

        // Keyed entities reused with identical IDs & component instances patched in place!
        expect(alice2.id).toBe(alice1.id);
        expect(bob2.id).toBe(bob1.id);
        expect(alice2.getComponent(Transform2D)).toBe(aliceTransform);
        expect(aliceTransform.position.x).toBe(15);
        expect(alice2.getComponent(Health)).toBe(aliceHealth);
        expect(aliceHealth.current).toBe(65);
        expect(alice2.hasComponent(Shield)).toBe(false);
        expect(bob2.getComponent(Shield)!.amount).toBe(15);
        expect(charlie).toBeDefined();

        // Child order updated to [Bob, Alice, Charlie]
        expect(mounted.entity.getComponent(Transform2D)!.childrenIds).toEqual([
            bob2.id,
            alice2.id,
            charlie.id,
        ]);

        // Remove Bob -> immediately inactive & unlinked, cleaned on flush
        mounted.update(
            <Squad
                members={[
                    { id: 'u1', name: 'Alice', x: 15, hp: 65 },
                    { id: 'u3', name: 'Charlie', x: 30, hp: 90 },
                ]}
            />,
        );
        expect(bob2.active).toBe(false);
        expect(mounted.entity.getComponent(Transform2D)!.childrenIds).toEqual([alice2.id, charlie.id]);

        mounted.destroy();
        expect(mounted.entity.active).toBe(false);
    });

    it('enforces E vs C boundaries with clear runtime errors', () => {
        const world = new World();

        // 1. Bare component cannot be passed to spawn()
        expect(() => spawn(world, <c.Health current={10} />)).toThrow(/expects an <entity> blueprint/i);

        // 2. Duplicate component on the same <entity>
        expect(() => (
            <entity name="dup">
                <c.Health current={10} />
                <c.Health current={20} />
            </entity>
        )).toThrow(/Duplicate component <Health>/i);

        // 3. Component cannot have children (runtime guard if bypassed via cast)
        const Custom = component(Shield);
        expect(() => (Custom as (p: Record<string, unknown>) => BlueprintNode)({ amount: 5, children: <c.Selectable /> }))
            .toThrow(/cannot have children/i);

        // 4. Fragment cannot be passed to single-entity spawn()
        expect(() => spawn(world, <><entity name="x" /></>)).toThrow(/Use spawnAll\(\)/i);

        // 5. Compile-time TypeScript guards (verified by tsc -p tsconfig.test.json --noEmit)
        void (() => {
            // @ts-expect-error Component tags forbid children at compile time
            const _badNest = <c.Health current={10}><c.Selectable /></c.Health>;
            // @ts-expect-error Required prop `current` must be provided
            const _missingProp = <c.Health />;
            // @ts-expect-error Wrong prop type rejected
            const _badType = <c.Transform2D x="not-a-number" />;
            return [_badNest, _missingProp, _badType];
        });
    });

    it('supports zero-extends defineComponent() and zero-registration direct TSX for all Component classes', () => {
        // Zero `extends Component`, zero manual registration!
        const EnemyTag = defineComponent('EnemyTag');
        const Armor = defineComponent('Armor', { value: 50, max: 50 }, {
            absorb(dmg: number): number {
                const blocked = Math.min(this.value, dmg);
                this.value -= blocked;
                return dmg - blocked;
            },
        });
        const ModelRef = defineComponent<{ id: string; scale?: number }>('ModelRef', { scale: 1 });
        const Bag = defineComponent('Bag', { items: [] as string[] });

        const world = new World();
        const e1 = spawn(
            world,
            <entity name="raider-1">
                <Transform3D x={10} y={2} z={-5} yaw={0.5} />
                <Camera3D fov={75} active />
                <Velocity vx={3} vy={4} />
                <Shield amount={25} />
                <Armor value={80} />
                <ModelRef id="raider_rig" />
                <Bag />
                <EnemyTag />
            </entity>,
        );

        const e2 = spawn(
            world,
            <entity name="raider-2">
                <ModelRef id="raider_rig" scale={1.5} />
                <Bag />
            </entity>,
        );

        // Verify direct class TSX instantiation (Transform3D / Camera3D / positional Velocity / field Shield)
        const tr = e1.getComponent(Transform3D)!;
        expect(tr.x).toBe(10);
        expect(tr.y).toBe(2);
        expect(tr.z).toBe(-5);
        expect(tr.yaw).toBeCloseTo(0.5);
        expect(e1.getComponent(Camera3D)!.fov).toBe(75);
        expect(e1.getComponent(Camera3D)!.active).toBe(true);
        expect(e1.getComponent(Velocity)!.vx).toBe(3);
        expect(e1.getComponent(Shield)!.amount).toBe(25);

        // Verify defineComponent ECS query, methods, defaults, and displayName
        expect(Armor.name).toBe('Armor');
        expect(world.query(EnemyTag).length).toBe(1);
        const armor = e1.getComponent(Armor)!;
        expect(armor.value).toBe(80);
        expect(armor.max).toBe(50);
        expect(armor.absorb(30)).toBe(0);
        expect(armor.value).toBe(50);

        const m1 = e1.getComponent(ModelRef)!;
        const m2 = e2.getComponent(ModelRef)!;
        expect(m1.id).toBe('raider_rig');
        expect(m1.scale).toBe(1);
        expect(m2.scale).toBe(1.5);

        // Verify cloned default arrays never alias across instances
        e1.getComponent(Bag)!.items.push('medkit');
        expect(e2.getComponent(Bag)!.items).toEqual([]);

        // Verify imperative `new` works identically
        const manualArmor = new Armor({ value: 120 });
        expect(manualArmor.value).toBe(120);
        expect(manualArmor.max).toBe(50);
        expect(manualArmor instanceof Component).toBe(true);

        // Verify mountEntity live patching on defineComponent + direct classes
        const mounted = mountEntity(
            world,
            <entity name="live-actor">
                <Transform3D x={1} y={2} z={3} />
                <Armor value={40} />
            </entity>,
        );
        mounted.update(
            <entity name="live-actor">
                <Transform3D x={9} y={8} z={7} />
                <Armor value={15} />
            </entity>,
        );
        expect(mounted.entity.getComponent(Transform3D)!.x).toBe(9);
        expect(mounted.entity.getComponent(Armor)!.value).toBe(15);

        // Compile-time TypeScript checks for zero-registration TSX & defineComponent
        void (() => {
            // @ts-expect-error Missing required prop `id` on defineComponent<{ id: string }>
            const _missingId = <ModelRef />;
            // @ts-expect-error Wrong prop type on defineComponent
            const _badArmor = <Armor value="oops" />;
            // @ts-expect-error Unknown prop on direct Component subclass
            const _badField = <Transform3D nope={123} />;
            // @ts-expect-error Children forbidden on defineComponent tag
            const _badChild1 = <Armor value={10}><EnemyTag /></Armor>;
            // @ts-expect-error Children forbidden on direct Component subclass
            const _badChild2 = <Transform3D x={1}><EnemyTag /></Transform3D>;
            return [_missingId, _badArmor, _badField, _badChild1, _badChild2];
        });
    });
});
