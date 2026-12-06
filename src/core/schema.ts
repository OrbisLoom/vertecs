/**
 * Zero-dependency command argument schema validation & JSON Schema (draft-07) export for AI agent tool lists.
 *
 *   const args = S.obj({ item: S.str(), n: S.int({ min: 1, optional: true }) });
 *   check(args, { item: 'log.pine', n: 0 });
 */

export type Schema =
    | { t: 'str'; optional?: boolean; enum?: readonly string[]; desc?: string }
    | { t: 'num'; optional?: boolean; min?: number; max?: number; int?: boolean; desc?: string }
    | { t: 'bool'; optional?: boolean; desc?: string }
    | { t: 'obj'; optional?: boolean; props: Record<string, Schema>; extra?: boolean; desc?: string }
    | { t: 'arr'; optional?: boolean; item: Schema; min?: number; max?: number; desc?: string }
    | { t: 'any'; optional?: boolean; desc?: string }
    | { t: 'or'; optional?: boolean; of: readonly Schema[]; desc?: string };

type Opt = { optional?: boolean; desc?: string };
export const S = {
    str: (o: Opt & { enum?: readonly string[] } = {}): Schema => ({ t: 'str', ...o }),
    num: (o: Opt & { min?: number; max?: number } = {}): Schema => ({ t: 'num', ...o }),
    int: (o: Opt & { min?: number; max?: number } = {}): Schema => ({ t: 'num', int: true, ...o }),
    bool: (o: Opt = {}): Schema => ({ t: 'bool', ...o }),
    enum: (values: readonly string[], o: Opt = {}): Schema => ({ t: 'str', enum: values, ...o }),
    /** extra = 允许没列出的字段（默认不允许：Agent 拼错字段名要能发现） */
    obj: (props: Record<string, Schema>, o: Opt & { extra?: boolean } = {}): Schema => ({ t: 'obj', props, ...o }),
    arr: (item: Schema, o: Opt & { min?: number; max?: number } = {}): Schema => ({ t: 'arr', item, ...o }),
    any: (o: Opt = {}): Schema => ({ t: 'any', ...o }),
    or: (of: readonly Schema[], o: Opt = {}): Schema => ({ t: 'or', of, ...o }),
    /** 可选版（不改原 schema） */
    opt: (s: Schema): Schema => ({ ...s, optional: true }),
    /** 没有参数的命令 */
    none: (): Schema => ({ t: 'obj', props: {}, extra: true }),
};

const kind = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

/** 校验；合格返回 null，不合格返回"哪个字段：哪里不对" */
export function check(s: Schema, v: unknown, path = ''): string | null {
    const at = path ? `${path}：` : '';
    if (v === undefined || v === null) return s.optional || s.t === 'any' ? null : path ? `${path}：缺了` : '缺参数';
    switch (s.t) {
        case 'any': return null;
        case 'str':
            if (typeof v !== 'string') return `${at}要文字，给的是 ${kind(v)}`;
            if (s.enum && !s.enum.includes(v)) return `${at}只能是 ${s.enum.join(' / ')}，给的是 ${v}`;
            return null;
        case 'num':
            if (typeof v !== 'number' || !Number.isFinite(v)) return `${at}要数字，给的是 ${kind(v)}`;
            if (s.int && !Number.isInteger(v)) return `${at}要整数，给的是 ${v}`;
            if (s.min !== undefined && v < s.min) return `${at}至少 ${s.min}`;
            if (s.max !== undefined && v > s.max) return `${at}最多 ${s.max}`;
            return null;
        case 'bool': return typeof v === 'boolean' ? null : `${at}要真 / 假，给的是 ${kind(v)}`;
        case 'arr': {
            if (!Array.isArray(v)) return `${at}要列表，给的是 ${kind(v)}`;
            if (s.min !== undefined && v.length < s.min) return `${at}至少 ${s.min} 项`;
            if (s.max !== undefined && v.length > s.max) return `${at}最多 ${s.max} 项`;
            for (let i = 0; i < v.length; i++) { const e = check(s.item, v[i], `${path}[${i}]`); if (e) return e; }
            return null;
        }
        case 'obj': {
            if (typeof v !== 'object' || Array.isArray(v)) return `${at}要对象，给的是 ${kind(v)}`;
            const o = v as Record<string, unknown>;
            for (const [k, ps] of Object.entries(s.props)) { const e = check(ps, o[k], path ? `${path}.${k}` : k); if (e) return e; }
            if (!s.extra) for (const k of Object.keys(o)) if (!(k in s.props) && o[k] !== undefined) return `${path ? `${path}.` : ''}${k}：不认得这个字段（能用：${Object.keys(s.props).join('、') || '无'}）`;
            return null;
        }
        case 'or': {
            const errs = s.of.map((x) => check(x, v, path));
            return errs.some((e) => e === null) ? null : errs[0];
        }
    }
}

/** 导出成 JSON Schema（draft-07 子集），Agent 的工具清单直接用 */
export function toJsonSchema(s: Schema): Record<string, unknown> {
    const d = s.desc ? { description: s.desc } : {};
    switch (s.t) {
        case 'any': return { ...d };
        case 'str': return { type: 'string', ...(s.enum ? { enum: [...s.enum] } : {}), ...d };
        case 'num': return { type: s.int ? 'integer' : 'number', ...(s.min !== undefined ? { minimum: s.min } : {}), ...(s.max !== undefined ? { maximum: s.max } : {}), ...d };
        case 'bool': return { type: 'boolean', ...d };
        case 'arr': return { type: 'array', items: toJsonSchema(s.item), ...(s.min !== undefined ? { minItems: s.min } : {}), ...(s.max !== undefined ? { maxItems: s.max } : {}), ...d };
        case 'obj': {
            const req = Object.entries(s.props).filter(([, p]) => !p.optional).map(([k]) => k);
            return { type: 'object', properties: Object.fromEntries(Object.entries(s.props).map(([k, p]) => [k, toJsonSchema(p)])), ...(req.length ? { required: req } : {}), additionalProperties: !!s.extra, ...d };
        }
        case 'or': return { anyOf: s.of.map(toJsonSchema), ...d };
    }
}
