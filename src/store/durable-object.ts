import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../env';
import { type Inbox, InboxStore } from './store';

type Args<K extends keyof InboxStore> = Parameters<InboxStore[K]>;

/** One instance holds everything. Each method hands over to InboxStore. */
export class InboxObject extends DurableObject<Env> {
  private readonly store: InboxStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new InboxStore(ctx.storage.sql as never);
  }

  missedCall(...a: Args<'missedCall'>) { return this.store.missedCall(...a); }
  claimReply(...a: Args<'claimReply'>) { return this.store.claimReply(...a); }
  finishText(...a: Args<'finishText'>) { return this.store.finishText(...a); }
  textReport(...a: Args<'textReport'>) { return this.store.textReport(...a); }
  settleText(...a: Args<'settleText'>) { return this.store.settleText(...a); }
  receiveText(...a: Args<'receiveText'>) { return this.store.receiveText(...a); }
  saveSorting(...a: Args<'saveSorting'>) { return this.store.saveSorting(...a); }
  claimAlert(...a: Args<'claimAlert'>) { return this.store.claimAlert(...a); }
  releaseAlert(...a: Args<'releaseAlert'>) { return this.store.releaseAlert(...a); }
  conversation(...a: Args<'conversation'>) { return this.store.conversation(...a); }
  messages(...a: Args<'messages'>) { return this.store.messages(...a); }
  conversations(...a: Args<'conversations'>) { return this.store.conversations(...a); }
  setState(...a: Args<'setState'>) { return this.store.setState(...a); }
  setBlocked(...a: Args<'setBlocked'>) { return this.store.setBlocked(...a); }
  createSession(...a: Args<'createSession'>) { return this.store.createSession(...a); }
  session(...a: Args<'session'>) { return this.store.session(...a); }
  endSession(...a: Args<'endSession'>) { return this.store.endSession(...a); }
  addActivity(...a: Args<'addActivity'>) { return this.store.addActivity(...a); }
  activity(...a: Args<'activity'>) { return this.store.activity(...a); }
}

export const inboxFor = (env: Env): Inbox => env.INBOX.getByName('main') as unknown as Inbox;
