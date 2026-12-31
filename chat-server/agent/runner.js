'use strict';
// The Pi agent loop (pi-agent-core) over an OpenAI-compatible endpoint. Only the
// tools passed in exist: no Pi shell or file tools, extensions, settings or
// context files are loaded. Pi is ES-module only, so it is imported on demand.
let pi;
function loadPi() {
    return pi ||= Promise.all([
        import('@earendil-works/pi-agent-core'),
        import('@earendil-works/pi-ai'),
        import('@earendil-works/pi-ai/api/openai-completions'),
    ]).then(([core, ai, completions]) => ({ Agent: core.Agent, failStream: ai.createAssistantMessageEventStream, streamSimple: completions.streamSimple }));
}

const emptyUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
const textOf = message => message.content.filter(part => part.type === 'text').map(part => part.text).join('')
    .replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();

function createRunner({ config, budget, onError }) {
    const modelFor = (id, images) => ({
        id, name: id, api: 'openai-completions', provider: 'nvidia', baseUrl: config.baseUrl,
        reasoning: false, input: images ? ['text', 'image'] : ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 4096,
    });
    // Never rejects: resolves { ok, text } or { ok: false, failure }.
    return async function run({ kind, system, prompt, images, tools = [], modelId = config.model, maxTurns = 1, timeoutMs, maxTokens = 4096 }) {
        let failure = null, turns = 0, agent, timer, loaded;
        const fail = (model, reason) => {
            failure ||= reason;
            const stream = loaded.failStream();
            const message = { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id,
                usage: emptyUsage(), stopReason: 'error', errorMessage: reason, timestamp: Date.now() };
            queueMicrotask(() => stream.push({ type: 'error', reason: 'error', error: message }));
            return stream;
        };
        try {
            loaded = await loadPi();
            agent = new loaded.Agent({
                initialState: { systemPrompt: system, model: modelFor(modelId, !!images), tools, thinkingLevel: 'off' },
                streamFn: (model, context, options) => {
                    if (turns >= maxTurns) return fail(model, 'steps');
                    if (!budget.take(kind)) return fail(model, 'busy');
                    turns += 1;
                    // No retries: each would be a request the budget did not count.
                    return loaded.streamSimple(model, context, { ...options, apiKey: config.apiKey, maxRetries: 0, maxTokens, timeoutMs });
                },
                toolExecution: 'sequential',
                identity: { attribution: null },
            });
            const expired = new Promise(resolve => {
                timer = setTimeout(() => { failure ||= 'timeout'; agent.abort(); resolve(); }, timeoutMs);
                timer.unref?.();
            });
            await Promise.race([agent.prompt(prompt, images), expired]);
            const last = agent.state.messages.filter(message => message.role === 'assistant').at(-1);
            const text = last && !['error', 'aborted'].includes(last.stopReason) ? textOf(last) : '';
            if (text && !failure) return { ok: true, text, turns };
            if (!failure || failure === 'provider') {
                // Only the status: a provider's message could repeat the request.
                const status = /^\s*(\d{3})\b/.exec(last?.errorMessage || '')?.[1];
                onError?.({ code: 'model_request_failed', status: status ? Number(status) : undefined });
            }
            return { ok: false, failure: failure || 'provider', turns };
        } catch (error) {
            onError?.({ code: 'agent_failed', error: error?.name });
            return { ok: false, failure: failure || 'provider', turns };
        } finally { clearTimeout(timer); }
    };
}
module.exports = { createRunner };
