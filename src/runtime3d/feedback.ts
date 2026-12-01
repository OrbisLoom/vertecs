/**
 * 交互反馈层（手机上的"交互感"，doc 55 §10）：每个输入都要有即时、看得见 / 听得见 / 摸得到的回应。
 *
 * - 看：点击涟漪（能走 = 白圈、做不了 = 红叉）、目的地脉冲圈 + 虚线路线、目标底下的选中框、采集进度环、
 *   每采一下目标晃动 + 飞碎屑、长按时手指下的进度圈、按钮按下态、菜单 / 面板弹出动画；
 * - 听：WebAudio 现场合成的短音效（点、砍、敲、捡到、出错、收钱），不要素材文件；第一次触摸时解锁音频；
 * - 摸：安卓上 `navigator.vibrate` 短震（iOS 网页不支持，打包成 App 后换 Capacitor Haptics）。
 *
 * 全部是表现层，不进规则层。图形画进 Pixi UI 叠层的 world-ui 层（feedbackPixi.ts，doc 59 M4）；没有叠层 = 只有声音 / 震动。
 * 运行壳的 HUD 工具箱带一份（doc 58 §3.6），各玩法共用。
 */

export type RippleKind = 'walk' | 'act' | 'bad';
export type SfxKind = 'tap' | 'chop' | 'mine' | 'pick' | 'get' | 'bad' | 'coin' | 'open';

/** 路线显示多久（秒），之后 0.4 秒淡出 */
const PATH_SHOW = 1.2;

/** 现场合成的音效：噪声爆音 + 正弦 / 方波包络。音量小、时长 < 0.2 秒 */
class Sfx {
    private ctx: AudioContext | null = null;
    private noise: AudioBuffer | null = null;
    enabled = true;
    volume = 0.5;

    unlock(): void {
        if (this.ctx) { if (this.ctx.state === 'suspended') void this.ctx.resume(); return; }
        try {
            const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
            this.ctx = new AC();
            const n = this.ctx.createBuffer(1, this.ctx.sampleRate * 0.25, this.ctx.sampleRate);
            const d = n.getChannelData(0);
            for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
            this.noise = n;
        } catch { this.ctx = null; }
    }

    play(kind: SfxKind): void {
        const c = this.ctx;
        if (!c || !this.enabled || c.state !== 'running') return;
        const t = c.currentTime, out = c.createGain();
        out.gain.value = this.volume;
        out.connect(c.destination);
        const tone = (type: OscillatorType, f0: number, f1: number, dur: number, vol: number, at = 0) => {
            const o = c.createOscillator(), g = c.createGain();
            o.type = type;
            o.frequency.setValueAtTime(f0, t + at);
            o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + at + dur);
            g.gain.setValueAtTime(0.0001, t + at);
            g.gain.exponentialRampToValueAtTime(vol, t + at + 0.008);
            g.gain.exponentialRampToValueAtTime(0.0001, t + at + dur);
            o.connect(g).connect(out);
            o.start(t + at); o.stop(t + at + dur + 0.02);
        };
        const burst = (freq: number, q: number, dur: number, vol: number) => {
            if (!this.noise) return;
            const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
            s.buffer = this.noise;
            f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
            g.gain.setValueAtTime(vol, t);
            g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
            s.connect(f).connect(g).connect(out);
            s.start(t); s.stop(t + dur + 0.02);
        };
        switch (kind) {
            case 'tap': tone('sine', 880, 660, 0.05, 0.15); break;
            case 'open': tone('sine', 520, 780, 0.07, 0.15); break;
            case 'chop': burst(900, 1.2, 0.09, 0.6); tone('triangle', 180, 90, 0.08, 0.25); break;
            case 'mine': burst(2600, 3, 0.07, 0.5); tone('square', 420, 300, 0.05, 0.08); break;
            case 'pick': burst(3500, 0.8, 0.05, 0.25); break;
            case 'get': tone('sine', 660, 990, 0.09, 0.18); break;
            case 'coin': tone('sine', 1320, 1320, 0.07, 0.15); tone('sine', 1760, 1760, 0.12, 0.15, 0.07); break;
            case 'bad': tone('square', 160, 110, 0.14, 0.12); break;
        }
    }
}

/** 每帧要画的反馈（点都是画布 CSS 像素；不显示的传 null） */
export interface FeedbackFrame {
    path: { x: number; y: number }[] | null;
    /** 路线出现了多久（秒）：只在点下去以后显示 PATH_SHOW 秒、然后淡出 */
    pathAge?: number;
    goal: { x: number; y: number } | null;
    target: { x: number; y: number; top: number } | null;
    progress: number | null;
    press: { x: number; y: number; k: number } | null;
    /** 角色：脚底点、头顶的画面 y */
    me?: { x: number; y: number; top: number } | null;
    /** 其他角色脚下的小圈 */
    marks?: { x: number; y: number; color: string }[];
}
/** 反馈图形的部件（e2e 探针：各部件这一帧画没画出来） */
export type FeedbackPart = 'path' | 'goal' | 'target' | 'progress' | 'press' | 'me' | 'marks';

/** 路线的不透明度系数：点下去后 PATH_SHOW 秒内 1，之后 0.4 秒淡到 0 */
export const pathFade = (age: number | undefined): number => (age === undefined ? 1 : Math.max(0, Math.min(1, (PATH_SHOW - age) / 0.4)));

/** 反馈图形的画法（Pixi Graphics，doc 59 UT6 / M4） */
export interface FeedbackView {
    frame(o: FeedbackFrame, dt: number): void;
    ripple(x: number, y: number, kind: RippleKind): void;
    chips(x: number, y: number, color: string, n: number): void;
    /** 各部件这一帧画没画（e2e） */
    shown(): Record<FeedbackPart, boolean>;
    dispose(): void;
}

const NO_PARTS: Record<FeedbackPart, boolean> = { path: false, goal: false, target: false, progress: false, press: false, me: false, marks: false };
/** 没有 UI 叠层时：什么也不画 */
const NULL_VIEW: FeedbackView = { frame() {}, ripple() {}, chips() {}, shown: () => ({ ...NO_PARTS }), dispose() {} };

export class Feedback {
    readonly sfx = new Sfx();
    haptics = true;
    /** 上一帧画的东西（视图无关；e2e 用） */
    last: FeedbackFrame | null = null;
    private view: FeedbackView = NULL_VIEW;

    /** 换画法（有 UI 叠层时换成 Pixi，doc 59 M4）；旧的拆掉 */
    setView(v: FeedbackView): void { this.view.dispose(); this.view = v; }
    get viewKind(): 'pixi' | 'none' { return this.view === NULL_VIEW ? 'none' : 'pixi'; }
    /** 各部件这一帧画没画（e2e） */
    shown(): Record<FeedbackPart, boolean> { return this.view.shown(); }

    /** 第一次触摸时调：浏览器只允许在用户手势里开声音 */
    unlock(): void { this.sfx.unlock(); }

    play(k: SfxKind): void { this.sfx.play(k); }

    buzz(kind: 'tap' | 'hit' | 'bad' | 'ok'): void {
        if (!this.haptics || typeof navigator === 'undefined' || !navigator.vibrate) return;
        try { navigator.vibrate(kind === 'tap' ? 6 : kind === 'hit' ? 12 : kind === 'ok' ? [10, 40, 18] : [30, 50, 30]); } catch { /* 不支持就算了 */ }
    }

    /** 点击涟漪：能走 / 能干 = 白 / 黄圈；做不了 = 红叉 + 震动 + 低音 */
    ripple(x: number, y: number, kind: RippleKind): void {
        this.view.ripple(x, y, kind);
        if (kind === 'bad') { this.play('bad'); this.buzz('bad'); } else { this.play('tap'); this.buzz('tap'); }
    }

    /** 每采一单位：在目标顶上飞几片碎屑（颜色按东西） */
    chips(x: number, y: number, color: string, n = 6): void { this.view.chips(x, y, color, n); }

    /** 每帧画：路线、目的地、目标框与进度、长按进度、角色标记（点都是画布 CSS 像素） */
    frame(o: FeedbackFrame, dt: number): void {
        this.last = o;
        this.view.frame(o, dt);
    }

    dispose(): void { this.view.dispose(); this.view = NULL_VIEW; }
}
