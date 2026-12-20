import assert from 'node:assert/strict';
import test from 'node:test';
import { buildContinuityHandoffPack } from './continuityHandoff.ts';
import {
  generateOrContinueDramaScriptWithGlm,
  parseScriptWithNebiusGlm,
  polishShotBlockingAndActionWithGlm,
  resolveNebiusGlmModelId,
  resolveSafeNebiusBaseUrl,
} from './nebiusGlmClient.ts';
import { createDefaultEpisodeProject } from './orchestrator.ts';
import { PipelinePermanentError } from './retryAndState.ts';

test('Nebius GLM-5.4 client validates HTTPS/public base URL, normalizes model IDs, and handles reasoning_content + JSON screenplay/storyboard/shot responses', async () => {
  assert.equal(resolveNebiusGlmModelId(''), 'zai-org/GLM-5.4');
  assert.equal(resolveNebiusGlmModelId('glm-5.4'), 'zai-org/GLM-5.4');
  assert.equal(
    resolveSafeNebiusBaseUrl(
      'https://api.tokenfactory.eu-south1.nebius.com/v1/'
    ),
    'https://api.tokenfactory.eu-south1.nebius.com/v1'
  );
  assert.throws(
    () =>
      resolveSafeNebiusBaseUrl(
        'http://api.tokenfactory.eu-south1.nebius.com/v1/'
      ),
    (err: unknown) => err instanceof PipelinePermanentError
  );
  assert.throws(
    () => resolveSafeNebiusBaseUrl('https://192.168.1.10/v1'),
    (err: unknown) => err instanceof PipelinePermanentError
  );

  const project = createDefaultEpisodeProject();
  const handoff = buildContinuityHandoffPack(project);

  let callIndex = 0;
  const capturedBodies: Array<Record<string, unknown>> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    assert.equal(
      url,
      'https://api.tokenfactory.eu-south1.nebius.com/v1/chat/completions'
    );
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), 'Bearer test-nebius-token');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    capturedBodies.push(body);
    callIndex += 1;

    if (callIndex === 1) {
      // 1) Continuation script generation response (with reasoning_content + ```json fenced content)
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                reasoning_content: 'Check 4 continuity ledgers first...',
                content:
                  '```json\n{"episodeTitle":"《借我一天》第 2 集 · 餐桌追问","scriptText":"# 老何家餐桌 · 晨\\n阿兰放下筷子紧盯小周：“昨天说的事，你到底记不记得？”\\n小周手心出汗握紧口袋里的工单：“昨晚太累了，我先出门上工！”","hookSummary":"阿兰当面识破小周神情异样，工单险些滑落曝光"}\n```',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (callIndex === 2) {
      // 2) Storyboard breakdown response (verifying spoken dialogue locks cameraMovement to 固定镜头 & >=4s)
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                reasoning_content: 'Break into 2 alternating shots...',
                content: JSON.stringify([
                  {
                    sceneId: '老何家餐桌',
                    characterIds: ['阿兰', '小周'],
                    speakerCharacterId: '阿兰',
                    shotSize: '中景',
                    cameraAngle: '过肩机位',
                    cameraMovement: '缓慢推镜头',
                    focalLength: '35mm',
                    durationSec: 3,
                    blocking: '阿兰站餐桌右侧俯视左侧的小周',
                    actionDescription: '阿兰放下筷子目光逼视',
                    dialogue: '昨天说的事，你到底记不记得？',
                  },
                ]),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // 3) Single-shot director polish response
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              reasoning_content: 'Refine axis blocking and closed-mouth co-star...',
              content: JSON.stringify({
                blocking:
                  '老何坐棋摊左侧前景三分点，小周站右侧接单，两人保持锁定正反打轴线',
                actionDescription:
                  '老何指节微紧将折叠工单与现金推过桌面，小周保持嘴巴闭合低头注视工单',
                directorNote: '明确前景焦点支点并锁定旁听者小周闭嘴倾听',
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const override = {
    apiKey: 'test-nebius-token',
    fetchFn: mockFetch,
  };

  // Test 1: 4-ledger continuation script
  const genRes = await generateOrContinueDramaScriptWithGlm(
    {
      mode: 'continue-next',
      lockCard: project.lockCard,
      continuityHandoff: handoff,
      nextEpisodeNumber: 2,
    },
    override
  );
  assert.equal(genRes.modelId, 'zai-org/GLM-5.4');
  assert.equal(genRes.episodeTitle, '《借我一天》第 2 集 · 餐桌追问');
  assert.ok(genRes.scriptText.includes('# 老何家餐桌 · 晨'));
  assert.equal(capturedBodies[0].max_tokens, 16384);

  // Test 2: Script breakdown enforces 固定镜头 on spoken dialogue & maps character/scene aliases to IDs
  const shots = await parseScriptWithNebiusGlm(
    genRes.scriptText,
    project.lockCard,
    override
  );
  assert.equal(shots.length, 1);
  assert.equal(shots[0].sceneId, 'SC-002');
  assert.deepEqual(shots[0].characterIds, ['CH-003', 'CH-002']);
  assert.equal(shots[0].speakerCharacterId, 'CH-003');
  assert.equal(shots[0].cameraMovement, '固定镜头');
  assert.ok(shots[0].durationSec >= 4);

  // Test 3: Single-shot polish
  const polished = await polishShotBlockingAndActionWithGlm(
    {
      shot: project.shots[0],
      lockCard: project.lockCard,
    },
    override
  );
  assert.ok(polished.blocking.includes('三分点'));
  assert.ok(polished.actionDescription.includes('嘴巴闭合'));
  assert.equal(polished.modelId, 'zai-org/GLM-5.4');
});

test('GLM client automatically routes through AIAND_API_KEY (api.aiand.com/v1 zai-org/glm-5.3) when NEBIUS_API_KEY is unset', async () => {
  const { callNebiusGlmChat } = await import('./nebiusGlmClient.ts');
  const prevNebius = process.env.NEBIUS_API_KEY;
  const prevAiand = process.env.AIAND_API_KEY;
  delete process.env.NEBIUS_API_KEY;
  process.env.AIAND_API_KEY = 'test-aiand-only-token';

  try {
    let capturedUrl = '';
    let capturedModel = '';
    let capturedAuth = '';
    let capturedEffort = '';
    const res = await callNebiusGlmChat(
      [{ role: 'user', content: 'ping' }],
      {
        fetchFn: async (input, init) => {
          capturedUrl = typeof input === 'string' ? input : input.toString();
          capturedAuth = new Headers(init?.headers).get('authorization') ?? '';
          const body = JSON.parse(String(init?.body)) as {
            model: string;
            reasoning_effort?: string;
          };
          capturedModel = body.model;
          capturedEffort = body.reasoning_effort ?? '';
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: '{"ok":true}' } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        },
      }
    );

    assert.equal(capturedUrl, 'https://api.aiand.com/v1/chat/completions');
    assert.equal(capturedAuth, 'Bearer test-aiand-only-token');
    assert.equal(capturedModel, 'zai-org/glm-5.3');
    assert.equal(capturedEffort, 'low');
    assert.equal(res.modelId, 'zai-org/glm-5.3');
    assert.equal(res.content, '{"ok":true}');
  } finally {
    if (prevNebius === undefined) delete process.env.NEBIUS_API_KEY;
    else process.env.NEBIUS_API_KEY = prevNebius;
    if (prevAiand === undefined) delete process.env.AIAND_API_KEY;
    else process.env.AIAND_API_KEY = prevAiand;
  }
});

