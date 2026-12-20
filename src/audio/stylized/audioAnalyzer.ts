/**
 * Pure-TypeScript, zero-dependency acoustic probe (runs identically in Node.js and Browser).
 *
 * Extracts quantitative audio diagnostics for AI agents and automated QA:
 * - duration, peak amplitude & peak timestamp (for syncing SFX impacts to animation hit frames)
 * - leading / trailing silence (for automatic `offsetSec` / `trimStartSec` computation)
 * - RMS dB & approximate gated LUFS (for cross-cast loudness normalization)
 * - fundamental pitch F0 estimate via autocorrelation (for cast pitch-collision audits)
 * - 30fps normalized lip-sync amplitude envelope `lipSyncEnvelope30fps[]`
 */

export interface AudioAnalysisReport {
    readonly sampleRate: number;
    readonly durationSec: number;
    readonly peakAmplitude: number;
    readonly peakTimeSec: number;
    readonly rmsDb: number;
    readonly approxLufs: number;
    readonly leadingSilenceSec: number;
    readonly trailingSilenceSec: number;
    /** Estimated median fundamental frequency (Hz) on voiced frames, or `null` for unvoiced/percussive SFX. */
    readonly estimatedF0Hz: number | null;
    /** Normalized [0..1] amplitude envelope sampled at 30fps for deterministic lip-sync playback. */
    readonly lipSyncEnvelope30fps: readonly number[];
}

export interface AudioAnalyzeOptions {
    /** Amplitude threshold below which samples count as silence (default `0.015`, ~-36 dBFS). */
    readonly silenceThreshold?: number;
    /** Envelope sample rate in Hz (default `30`). */
    readonly envelopeFps?: number;
}

/**
 * Analyzes mono Float32 PCM samples (`[-1, 1]`) and returns a deterministic `AudioAnalysisReport`.
 */
export function analyzePcmAudio(
    samples: Float32Array | readonly number[],
    sampleRate: number,
    options: AudioAnalyzeOptions = {},
): AudioAnalysisReport {
    const n = samples.length;
    const sr = Math.max(1, sampleRate);
    if (n === 0) {
        return {
            sampleRate: sr,
            durationSec: 0,
            peakAmplitude: 0,
            peakTimeSec: 0,
            rmsDb: -Infinity,
            approxLufs: -Infinity,
            leadingSilenceSec: 0,
            trailingSilenceSec: 0,
            estimatedF0Hz: null,
            lipSyncEnvelope30fps: [],
        };
    }

    const silenceThresh = options.silenceThreshold ?? 0.015;
    const envFps = Math.max(1, options.envelopeFps ?? 30);

    let peakAmplitude = 0;
    let peakIndex = 0;
    let sumSq = 0;
    let firstNonSilent = -1;
    let lastNonSilent = -1;

    for (let i = 0; i < n; i++) {
        const s = samples[i];
        const a = Math.abs(s);
        sumSq += s * s;
        if (a > peakAmplitude) {
            peakAmplitude = a;
            peakIndex = i;
        }
        if (a >= silenceThresh) {
            if (firstNonSilent === -1) firstNonSilent = i;
            lastNonSilent = i;
        }
    }

    const durationSec = n / sr;
    const peakTimeSec = peakIndex / sr;
    const rms = Math.sqrt(sumSq / n);
    const rmsDb = rms > 1e-7 ? 20 * Math.log10(rms) : -120;

    // Approximate gated loudness (excludes silent head/tail frames, close to BS.1770 LUFS for speech)
    let activeSumSq = 0;
    let activeCount = 0;
    if (firstNonSilent !== -1 && lastNonSilent >= firstNonSilent) {
        for (let i = firstNonSilent; i <= lastNonSilent; i++) {
            const s = samples[i];
            activeSumSq += s * s;
            activeCount++;
        }
    }
    const activeRms = activeCount > 0 ? Math.sqrt(activeSumSq / activeCount) : 0;
    const approxLufs = activeRms > 1e-7 ? (20 * Math.log10(activeRms) - 0.691) : -120;

    const leadingSilenceSec = firstNonSilent === -1 ? durationSec : firstNonSilent / sr;
    const trailingSilenceSec = lastNonSilent === -1 ? durationSec : (n - 1 - lastNonSilent) / sr;

    // 30fps normalized lip-sync envelope
    const frameSamples = Math.max(1, Math.round(sr / envFps));
    const frameCount = Math.max(1, Math.ceil(n / frameSamples));
    const rawEnv: number[] = [];
    let maxFrameRms = 0;
    for (let f = 0; f < frameCount; f++) {
        const start = f * frameSamples;
        const end = Math.min(n, start + frameSamples);
        let sq = 0;
        for (let i = start; i < end; i++) {
            const s = samples[i];
            sq += s * s;
        }
        const fRms = Math.sqrt(sq / Math.max(1, end - start));
        rawEnv.push(fRms);
        if (fRms > maxFrameRms) maxFrameRms = fRms;
    }
    const normDenom = Math.max(1e-5, maxFrameRms);
    const lipSyncEnvelope30fps = rawEnv.map((v) => {
        const norm = v / normDenom;
        return norm < 0.04 ? 0 : Math.min(1, Math.round(norm * 1000) / 1000);
    });

    // Fundamental frequency (F0) estimate via short-window autocorrelation across voiced windows
    const estimatedF0Hz = estimateMedianF0(samples, sr, firstNonSilent, lastNonSilent);

    return {
        sampleRate: sr,
        durationSec,
        peakAmplitude,
        peakTimeSec,
        rmsDb: Math.round(rmsDb * 100) / 100,
        approxLufs: Math.round(approxLufs * 100) / 100,
        leadingSilenceSec: Math.round(leadingSilenceSec * 10000) / 10000,
        trailingSilenceSec: Math.round(trailingSilenceSec * 10000) / 10000,
        estimatedF0Hz,
        lipSyncEnvelope30fps,
    };
}

function estimateMedianF0(
    samples: Float32Array | readonly number[],
    sr: number,
    startIdx: number,
    endIdx: number,
): number | null {
    if (startIdx < 0 || endIdx <= startIdx) return null;
    const minLag = Math.max(2, Math.floor(sr / 750)); // <= 750 Hz
    const maxLag = Math.min(Math.floor(sr / 65), Math.floor((endIdx - startIdx) / 2)); // >= 65 Hz
    if (maxLag <= minLag) return null;

    const winSize = Math.min(Math.floor(sr * 0.04), endIdx - startIdx); // 40ms window
    if (winSize <= maxLag * 2) return null;

    const hop = Math.max(1, Math.floor(winSize * 0.75));
    const f0Samples: number[] = [];

    for (let pos = startIdx; pos + winSize <= endIdx; pos += hop) {
        let energy = 0;
        for (let i = 0; i < winSize; i++) {
            const s = samples[pos + i];
            energy += s * s;
        }
        if (energy < 1e-4) continue;

        let bestLag = -1;
        let bestCorr = 0;
        const limit = winSize - maxLag;
        for (let lag = minLag; lag <= maxLag; lag++) {
            let dot = 0;
            let eA = 0;
            let eB = 0;
            for (let i = 0; i < limit; i++) {
                const a = samples[pos + i];
                const b = samples[pos + i + lag];
                dot += a * b;
                eA += a * a;
                eB += b * b;
            }
            const denom = Math.sqrt(eA * eB);
            const corr = denom > 1e-9 ? dot / denom : 0;
            if (corr > bestCorr) {
                bestCorr = corr;
                bestLag = lag;
            }
        }
        if (bestLag > 0 && bestCorr >= 0.55) {
            f0Samples.push(sr / bestLag);
        }
    }

    if (f0Samples.length === 0) return null;
    f0Samples.sort((a, b) => a - b);
    const mid = f0Samples[Math.floor(f0Samples.length / 2)];
    return Math.round(mid * 10) / 10;
}

/**
 * Checks pitch separation across a roster of voice profiles so characters stay audibly distinct.
 * Returns pairs whose fundamental pitch gap is under `minSemitones` while sharing the same flavor.
 */
export function auditRosterPitchSeparation(
    roster: readonly { id: string; basePitchHz: number; flavor: string }[],
    minSemitones = 2.5,
): { a: string; b: string; semitoneGap: number; flavor: string }[] {
    const conflicts: { a: string; b: string; semitoneGap: number; flavor: string }[] = [];
    for (let i = 0; i < roster.length; i++) {
        for (let j = i + 1; j < roster.length; j++) {
            const ra = roster[i];
            const rb = roster[j];
            if (ra.flavor !== rb.flavor) continue;
            const gap = Math.abs(12 * Math.log2(Math.max(1, ra.basePitchHz) / Math.max(1, rb.basePitchHz)));
            if (gap < minSemitones) {
                conflicts.push({
                    a: ra.id,
                    b: rb.id,
                    semitoneGap: Math.round(gap * 100) / 100,
                    flavor: ra.flavor,
                });
            }
        }
    }
    return conflicts;
}
