/** A single resolved policy, independent of whether preferences came from UI or PowerShell. */
export function effectiveSpeechTuning(environment: NodeJS.ProcessEnv, twoStage: boolean) {
  return {
    hotwords: (environment.VINXA_SPEECH_HOTWORDS ?? '').replace(/\s+/g, ' ').trim(),
    cpuThreads: environment.VINXA_CPU_THREADS ?? '4', beamSize: twoStage ? '1' : environment.VINXA_BEAM_SIZE ?? '1',
    intervalSeconds: twoStage ? '1' : environment.VINXA_STREAM_INTERVAL_SECONDS ?? '1',
    windowSeconds: twoStage ? '4' : environment.VINXA_STREAM_WINDOW_SECONDS ?? '6',
    encoderContextSeconds: environment.VINXA_ENCODER_CONTEXT_SECONDS ?? '6',
    vadThreshold: environment.VINXA_VAD_THRESHOLD ?? '0.5', vadRelease: environment.VINXA_VAD_RELEASE ?? '0.35'
  }
}
