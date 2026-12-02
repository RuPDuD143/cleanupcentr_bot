// Claims the voter reward (eosio::claimgbmvote) every ~24h10m, and then RE-VOTES through a proxy.
//
// Voting again after every claim is what keeps the vote strength at 100%, so the vote is sent after
// EVERY successful claim, even if the account already votes through the proxy.
// The vote is its OWN transaction, sent right after the claim, so a problem with it can never block or
// revert the claim. If the vote fails it is logged, remembered, and retried every 30 minutes until it works.
//
// One-time setup (signed by pesolargame1@active): let the generator permission send the vote, like it
// already does for claimgbmvote:
//   cleos push action eosio linkauth '["pesolargame1","eosio","voteproducer","generator"]' -p pesolargame1@active
//
// Variables:
//   WAX_PRIVATE_KEY   (secret) the key of the "generator" permission
//   WAX_ACCOUNT       default pesolargame1
//   WAX_PERMISSION    default generator
//   WAX_ENDPOINT      default https://wax.greymass.com
//   VOTE_PROXY        default top21.oig   (set it to an empty value to not vote at all)
//   VOTE_NOW=1        only send the vote right now (no claim) and exit: a quick test that the linkauth works

const fs = require('fs');
const path = require('path');
const { Api, JsonRpc } = require('eosjs');
const { JsSignatureProvider } = require('eosjs/dist/eosjs-jssig');

const ACCOUNT    = process.env.WAX_ACCOUNT    || 'pesolargame1';
const PERMISSION = process.env.WAX_PERMISSION || 'generator';
const ENDPOINT   = process.env.WAX_ENDPOINT   || 'https://wax.greymass.com';
const PROXY      = process.env.VOTE_PROXY === undefined ? 'top21.oig' : process.env.VOTE_PROXY;
const STATE      = path.join(__dirname, 'state-pesolar.json');

// 24h10m between claims (for 24h25m use (24 * 60 + 25))
const INTERVAL = (24 * 60 + 10) * 60 * 1000;
// wait this long after a failed attempt before trying again
const RETRY    = 30 * 60 * 1000;

const load = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } };
const save = (s) => fs.writeFileSync(STATE, JSON.stringify(s, null, 2) + '\n');

// Votes through PROXY (a fresh vote refreshes the vote strength). Never throws and never touches the claim.
async function vote(api) {   // returns true when the vote went through
  if (!PROXY) return true;
  const now = Date.now();
  try {
    const res = await api.transact({
      actions: [{
        account: 'eosio',
        name: 'voteproducer',
        authorization: [{ actor: ACCOUNT, permission: PERMISSION }],
        data: { voter: ACCOUNT, proxy: PROXY, producers: [] },
      }],
    }, { blocksBehind: 3, expireSeconds: 60 });
    const t = load(); delete t.votePending; delete t.lastVoteFail; save(t);
    console.log(new Date().toISOString(), `[${ACCOUNT}] voted through ${PROXY}`, res.transaction_id);
    return true;
  } catch (e) {
    save({ ...load(), lastVoteFail: now });
    console.error(new Date().toISOString(), `[${ACCOUNT}] vote failed (the claim is not affected), will retry:`, e.message);
    return false;
  }
}

(async () => {
  const key = process.env.WAX_PRIVATE_KEY;
  if (!key) { console.error('WAX_PRIVATE_KEY is not set'); process.exit(1); }

  const now = Date.now();
  const s = load();

  const rpc = new JsonRpc(ENDPOINT, { fetch });
  const api = new Api({ rpc, signatureProvider: new JsSignatureProvider([key]) });

  if (process.env.VOTE_NOW) { process.exit((await vote(api)) ? 0 : 1); }   // test: just the vote (exit code 1 if it failed)

  if (s.lastClaim && now - s.lastClaim < INTERVAL) {
    const mins = Math.ceil((INTERVAL - (now - s.lastClaim)) / 60000);
    console.log(`[${ACCOUNT}] Not due yet (~${mins} min left).`);
    // a vote that failed after the last claim is retried (never more often than every 30 minutes)
    if (s.votePending) {
      if (s.lastVoteFail && now - s.lastVoteFail < RETRY) console.log(`[${ACCOUNT}] Vote: backing off after a recent failure.`);
      else await vote(api);
    }
    return;
  }
  if (s.lastFail && now - s.lastFail < RETRY) {
    console.log(`[${ACCOUNT}] Backing off after a recent failure.`);
    return;
  }

  try {
    const res = await api.transact({
      actions: [{
        account: 'eosio',
        name: 'claimgbmvote',
        authorization: [{ actor: ACCOUNT, permission: PERMISSION }],
        data: { owner: ACCOUNT },
      }],
    }, { blocksBehind: 3, expireSeconds: 60 });

    const t = load(); delete t.lastFail; save({ ...t, lastClaim: now, ...(PROXY ? { votePending: true } : {}) });
    console.log(new Date().toISOString(), `[${ACCOUNT}] claimed`, res.transaction_id);
  } catch (e) {
    save({ ...s, lastFail: now });
    console.error(new Date().toISOString(), `[${ACCOUNT}] failed:`, e.message);
    process.exit(1);
  }

  await vote(api);   // right after the claim, in its own transaction
})();
