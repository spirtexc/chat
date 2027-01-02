'use strict';
const { AsyncLocalStorage } = require('node:async_hooks');
// The keyed maps have no prototype, so a request value such as "constructor" never
// finds an entry. A structured clone is a plain object and must be converted back.
const restored = value => Array.isArray(value) ? value : Object.assign(Object.create(null), value);
// Serializes every application writer, including async uploads/archive jobs and maintenance.
class DurabilityGate {
    constructor(storage, state) { this.storage = storage; this.state = state; this.context = new AsyncLocalStorage(); this.busy = false; this.waiters = []; this.failed = false; }
    acquire() {
        if (this.closing) return Promise.reject(new Error('Server shutting down'));
        if (this.failed) return Promise.reject(new Error('Storage unavailable; operator recovery required'));
        if (!this.busy) { this.busy = true; return Promise.resolve(); }
        if (this.waiters.length >= 100) return Promise.reject(new Error('Server busy; retry later'));
        return new Promise((resolve,reject) => { const timer = setTimeout(() => { this.waiters = this.waiters.filter(item => item.resolve !== resolve); reject(new Error('Server busy; retry later')); },5000); this.waiters.push({resolve,reject,timer}); });
    }
    release() {
        const next = this.waiters.shift();
        if (next) { clearTimeout(next.timer); if (this.failed) { next.reject(new Error('Storage unavailable')); this.release(); } else next.resolve(); }
        else { this.busy = false; this.onIdle?.(); }
    }
    drain() {
        this.closing = true;
        for (const waiting of this.waiters.splice(0)) { clearTimeout(waiting.timer); waiting.reject(new Error('Server shutting down')); }
        if (!this.busy) return Promise.resolve();
        return new Promise(resolve => { this.onIdle = resolve; });
    }
    begin() {
        const ctx = { before: structuredClone(this.state), baseline: this.storage.baseline, effects: [], active: true, pending: 0 };
        this.storage.db.exec('BEGIN IMMEDIATE'); return ctx;
    }
    commit(ctx) {
        if (!ctx.active) return;
        // All entry points share the same fail-closed commit boundary. Work/validation
        // errors are rolled back by the caller without poisoning admission.
        try { this.storage.save(this.state); this.storage.db.exec('COMMIT'); }
        catch (error) { this.failed = true; throw error; }
        ctx.active = false;
        // A delivery failure cannot undo a durable transaction or turn it into a failed write.
        for (const effect of ctx.effects) { try { effect(); } catch { console.error('[DELIVERY] Post-commit effect failed'); } }
    }
    rollback(ctx) {
        if (!ctx?.active) return;
        try { if (this.storage.db.inTransaction) this.storage.db.exec('ROLLBACK'); }
        catch (error) { this.failed = true; throw error; }
        finally { for (const key of Object.keys(this.state)) this.state[key] = restored(ctx.before[key]); this.storage.baseline = ctx.baseline; ctx.active = false; this.afterRollback?.(); }
    }
    hold() {
        const ctx = this.context.getStore();
        if (!ctx?.active) throw new Error('Async writer must hold an active transaction');
        ctx.pending += 1; let released = false;
        return () => { if (released) return; released = true; ctx.pending -= 1; if (ctx.aborted && ctx.pending === 0) ctx.onAborted?.(); };
    }
    defer(effect) { const ctx = this.context.getStore(); if (ctx?.aborted) return; if (ctx?.active) ctx.effects.push(effect); else effect(); }
    async exclusive(work) { await this.acquire(); try { return await work(); } finally { this.release(); } }
    async run(work) {
        if (this.context.getStore()?.active) return work();
        return this.exclusive(async () => {
            let ctx;
            try { ctx = this.begin(); return await this.context.run(ctx, async () => { const result = await work(); this.commit(ctx); return result; }); }
            catch (error) { this.rollback(ctx); throw error; }
        });
    }
    middleware() {
        return async (req,res,next) => {
            try { await this.acquire(); } catch { res.set('Retry-After','5'); return res.status(503).json({error:'Storage busy or unavailable; retry later'}); }
            let ctx;
            try { ctx = this.begin(); } catch { this.release(); return res.status(503).json({error:'Storage unavailable; retry later'}); }
            const originalHead = res.writeHead, originalEnd = res.end;
            let done = false, failed = false;
            const finish = () => { if (done) return; done = true; this.release(); };
            const fail = () => {
                failed = true; this.rollback(ctx); this.failed = true; finish();
                res.removeHeader('Content-Length'); res.removeHeader('Content-Disposition'); res.statusCode = 503;
                res.setHeader('Content-Type','application/json'); originalHead.call(res,503);
                originalEnd.call(res,JSON.stringify({error:'Storage commit failed; operation not acknowledged. Recovery required.'}));
            };
            const settle = () => { if (ctx.aborted) return; if (res.statusCode >= 500) this.rollback(ctx); else this.commit(ctx); };
            res.writeHead = (...args) => { if (failed || ctx.aborted) return res; try { settle(); } catch { fail(); return res; } const result = originalHead.apply(res,args); finish(); return result; };
            res.end = (...args) => { if (failed || ctx.aborted || res.writableEnded) return res; try { settle(); } catch { fail(); return res; } const result = originalEnd.apply(res,args); finish(); return result; };
            ctx.onAborted = () => { this.rollback(ctx); finish(); };
            res.once('close', () => { if (!done) { ctx.aborted = true; if (ctx.pending === 0) ctx.onAborted(); } });
            this.context.run(ctx,next);
        };
    }
}
module.exports = { DurabilityGate };
