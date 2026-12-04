/** Guidance is relative, not an accuracy or latency guarantee.
 * https://github.com/openai/whisper#available-models-and-languages
 */
export const speechModelCatalog = [
  { id: 'tiny.en', name: 'Tiny English', description: 'English only · lowest processing cost',
    guidance: 'Use for quick English captions on limited hardware. Fastest and lightest option here, with more recognition errors than larger models. English only; unsuitable for Hindi transcription. Names and overlapping voices can still be missed.' },
  { id: 'base.en', name: 'Base English', description: 'English only · lightweight',
    guidance: 'Use for everyday English live captions when low delay matters. A step up from Tiny in recognition quality, with more processing. English only; choose a multilingual model for Hindi or Hinglish. Clear microphone audio helps.' },
  { id: 'base', name: 'Base multilingual', description: 'Multilingual · lightweight live captions',
    guidance: 'Use for multilingual live captions, including English and Hindi, when speed matters. Lighter than Small but more likely to miss names or difficult words. Vinxa uses this model for live captions in Base + Small mode.' },
  { id: 'small', name: 'Small multilingual', description: 'Multilingual · quality and processing tradeoff',
    guidance: 'Use when recognition quality matters more than the lowest delay. Generally improves on Base for difficult speech and multilingual audio, but needs more CPU and memory. Vinxa uses Small for post-recording refinement; live captions can lag on a laptop.' },
  { id: 'medium', name: 'Medium multilingual', description: 'Multilingual · higher processing demand',
    guidance: 'Use for quality-focused transcription on powerful hardware when you can accept longer processing. Generally more capable than Small, but much heavier on CPU and memory. CPU live captions may fall behind; start with a short test. Hindi names and crosstalk are not guaranteed.' },
  { id: 'large-v3', name: 'Large v3', description: 'Multilingual · highest processing demand here',
    guidance: 'Use for demanding multilingual audio when hardware and processing time allow. Highest-capacity option here, with substantial CPU and memory demand. Usually a poor choice for low-delay CPU captions. Larger size does not guarantee correct names, perfect crosstalk or speaker identification.' }
] as const
