import type { Phase5Result } from '../../../shared/phase5'

type Speech = NonNullable<Phase5Result['speech']>

export function selectSpeechLanguage(current:Speech,language:Speech['language']):Speech {
  return {...current,language,model:language!=='en'&&current.model.endsWith('.en')?'base':current.model}
}

export function selectSpeechModel(current:Speech,model:Speech['model']):Speech {
  return {...current,model,language:model.endsWith('.en')?'en':current.language}
}
