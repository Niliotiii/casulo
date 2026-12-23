import { z } from 'zod';
import type { GeminiProvider } from '../providers/gemini.js';
import type { RevisionPlan, ScriptStoryboard } from '../types.js';

export const revisionOverridesSchema = z.object({
  animateAi: z.boolean().optional(),
  imageModel: z.string().min(1).optional(),
  voice: z.string().min(1).optional(),
  ttsProvider: z.string().min(1).optional(),
  videoModel: z.string().min(1).optional(),
  captionStyle: z.string().min(1).optional(),
  musicTrackId: z.string().min(1).optional(),
});

export const revisionPlanSchema = z.object({
  target: z.enum([
    'render_only',
    'scenes_only',
    'narration_only',
    'script_revision',
    'full_restart',
  ]),
  rationale: z.string().min(1).optional(),
  sceneIndices: z.array(z.number().int().positive()).optional(),
  changeMusicTrack: z.boolean().optional(),
  needsNewResearch: z.boolean().optional(),
  instructions: z.string().min(1).optional(),
  overrides: revisionOverridesSchema.optional(),
});

export interface PlanRevisionInput {
  feedback: string;
  script: ScriptStoryboard;
  llmModel?: string;
}

function buildRevisionPrompt(input: PlanRevisionInput): string {
  const scenesList = input.script.scenes
    .slice()
    .sort((a, b) => a.index - b.index)
    .map(
      (scene) =>
        `- Cena ${scene.index} (${scene.durationSec}s, ${scene.cameraMotion}): ${scene.visualPrompt}`,
    )
    .join('\n');

  return [
    'Você é o planejador cirúrgico de revisões de um pipeline de YouTube Shorts.',
    'Seu objetivo é escolher a MENOR etapa possível para atender exatamente ao feedback do editor, evitando desperdiçar custo regenerando o que não precisa mudar.',
    '',
    'Ações válidas para o campo "target":',
    '- "render_only": trocar música/trilha sonora (defina changeMusicTrack: true), estilo de legenda ou apenas re-renderizar sem mexer em narração ou cenas.',
    '- "scenes_only": alterar, melhorar ou animar uma ou mais cenas específicas (liste os índices em sceneIndices), ou trocar modelo de imagem/animação AI (overrides.imageModel / overrides.animateAi / overrides.videoModel).',
    '- "narration_only": regravar apenas a narração (ex.: ritmo, entonação ou troca de voz via overrides.voice / overrides.ttsProvider) sem alterar texto ou cenas.',
    '- "script_revision": reescrever o roteiro/storyboard (defina needsNewResearch: true somente se pedir novos fatos/dados pesquisados; informe instructions com o que ajustar).',
    '- "full_restart": abandonar completamente o tema atual e recomeçar do zero com outro assunto.',
    '',
    'Roteiro atual:',
    `Narração: ${input.script.narrationText}`,
    `Clima musical atual: ${input.script.musicMood}`,
    'Cenas:',
    scenesList,
    '',
    `Feedback do editor: "${input.feedback}"`,
    '',
    'Responda EXCLUSIVAMENTE com JSON válido seguindo o formato:',
    '{',
    '  "target": "render_only" | "scenes_only" | "narration_only" | "script_revision" | "full_restart",',
    '  "rationale": string (opcional),',
    '  "sceneIndices": number[] (opcional, índices 1-based das cenas existentes),',
    '  "changeMusicTrack": boolean (opcional),',
    '  "needsNewResearch": boolean (opcional),',
    '  "instructions": string (opcional),',
    '  "overrides": {',
    '    "animateAi": boolean,',
    '    "imageModel": string,',
    '    "voice": string,',
    '    "ttsProvider": string,',
    '    "videoModel": string,',
    '    "captionStyle": string,',
    '    "musicTrackId": string',
    '  } (opcional)',
    '}',
  ].join('\n');
}

export async function planRevision(
  gemini: GeminiProvider,
  input: PlanRevisionInput,
): Promise<RevisionPlan> {
  const rawPlan = await gemini.generateStructuredJson({
    prompt: buildRevisionPrompt(input),
    schema: revisionPlanSchema,
    ...(input.llmModel ? { model: input.llmModel } : {}),
    temperature: 0.2,
  });

  // Re-validate explicitly in case provider is mocked or skips schema execution
  const parsed = revisionPlanSchema.parse(rawPlan);

  if (parsed.sceneIndices && parsed.sceneIndices.length > 0) {
    const validIndices = new Set(input.script.scenes.map((scene) => scene.index));
    const uniqueSorted = [...new Set(parsed.sceneIndices)].sort((a, b) => a - b);
    if (validIndices.size > 0) {
      const invalid = uniqueSorted.filter((index) => !validIndices.has(index));
      if (invalid.length > 0) {
        throw new Error(
          `Revision plan referenced non-existent scene indices: ${invalid.join(', ')}`,
        );
      }
    }
    parsed.sceneIndices = uniqueSorted;
  }

  return parsed;
}
