import {expect,it} from 'vitest'
import {selectSpeechLanguage,selectSpeechModel} from './speech-selection'

const initial={twoStage:false,language:'en' as const,model:'base.en' as const,hotwords:'',vadThreshold:0.5,vadRelease:0.35}

it('selects the multilingual base model for non-English language modes',()=>{
  for(const language of ['hinglish','auto','hi'] as const){
    expect(selectSpeechLanguage(initial,language)).toMatchObject({language,model:'base'})
  }
  expect(selectSpeechLanguage({...initial,model:'small'},'hinglish').model).toBe('small')
})

it('returns to English when an English-only model is selected',()=>{
  const multilingual=selectSpeechLanguage(initial,'hinglish')
  expect(selectSpeechModel(multilingual,'base.en')).toMatchObject({language:'en',model:'base.en'})
  expect(selectSpeechModel(multilingual,'tiny.en')).toMatchObject({language:'en',model:'tiny.en'})
})
