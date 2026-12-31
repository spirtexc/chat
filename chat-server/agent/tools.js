'use strict';
// Tool helpers and the tools both agents have: web search, page reading and
// looking at an image of the conversation.
const { normalizeUrl } = require('./web');
const { SiteError } = require('./sites');

const MAX_RESULT = 8000;
const result = value => ({ content: [{ type: 'text', text: (typeof value === 'string' ? value : JSON.stringify(value)).slice(0, MAX_RESULT) }] });
const string = description => ({ type: 'string', description, maxLength: 400 });
const integer = description => ({ type: 'integer', description, minimum: 1, maximum: 1000 });
const schema = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const tool = (name, description, parameters, execute) => ({
    name, label: name, description, parameters, execute: async (id, args, signal) => result(await execute(args || {}, signal)),
});

// `urls` holds what may be read: addresses a person wrote, then search results.
// `visit(url)` is the site list: it throws for a site that is not approved, and
// records it. `refuse` returns a reason once web access must stop.
function webTools({ search, readPage, urls, visit, refuse = () => null, note = () => {}, blocked = () => {} }) {
    let searches = 0, reads = 0;
    const failure = (error, otherwise) => {
        if (!(error instanceof SiteError)) return otherwise;
        blocked(error);
        note(`not approved: ${error.host}`);
        return error.status === 'denied' ? `Not fetched: the administrator does not allow the site ${error.host}.`
            : `Not fetched: the site ${error.host} needs the administrator's approval. Say so; the person can ask again after it is approved.`;
    };
    return [
        tool('web_search', 'Search the web. The query leaves this server, so never put private information in it.',
            schema({ query: string('Search words') }, ['query']), async ({ query }, signal) => {
                if (!search) return 'Web search is unavailable: it is not configured on this server.';
                if (refuse()) return refuse();
                if (++searches > 3) return 'No more searches for this message.';
                let found;
                try { found = await search.search(String(query).slice(0, 400), signal, visit); }
                catch (error) { return failure(error, 'Web search failed.'); }
                note(`searched: ${query}`);
                for (const item of found) urls.add(item.url);
                return found.length ? { untrusted_web_results: found } : 'No results.';
            }),
        tool('read_page', 'Read the text of a web page. Only addresses from web_search results or written in the request work.',
            schema({ url: { type: 'string', maxLength: 2000 } }, ['url']), async ({ url }, signal) => {
                if (refuse()) return refuse();
                const address = normalizeUrl(url);
                if (!address || !urls.has(address)) return 'Refused: only a search result or an address from the request can be read.';
                if (++reads > 3) return 'No more pages for this message.';
                try {
                    const text = await readPage(address, signal, visit);
                    note(`read: ${address}`);
                    return { untrusted_page_text: text };
                } catch (error) {
                    return failure(error, `The page could not be read (${error.message === 'address not allowed' ? 'address not allowed' : 'unavailable'}).`);
                }
            }),
    ];
}
module.exports = { tool, schema, string, integer, result, webTools };
