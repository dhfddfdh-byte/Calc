import {CONFIG} from './config.mjs';
const $=id=>document.getElementById(id);const keys=['tradeData','lockedPets','tradeBoardTrades','tb_pending','tb_completed','appTheme','calc_tracker_settings'];let token=null,user=null,revision=null,busy=false;
const configured=(()=>{try{const u=new URL(CONFIG.supabaseUrl);return u.protocol==='https:'&&u.hostname.endsWith('.supabase.co')&&u.pathname==='/'&&!u.username&&!u.password&&typeof CONFIG.supabasePublishableKey==='string'&&CONFIG.supabasePublishableKey.length>20}catch{return false}})();
$('status').textContent=configured?'Sign in to your Calc account.':'Cloud accounts are not configured. Guest data remains on this device.';for(const id of ['login','signup'])$(id).disabled=!configured;
async function request(path,method='GET',body){if(!configured)throw Error('Backend unavailable');const r=await fetch(CONFIG.supabaseUrl.replace(/\/$/,'')+path,{method,headers:{apikey:CONFIG.supabasePublishableKey,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(20000)});const data=await r.json().catch(()=>null);if(!r.ok)throw Error(data?.msg||data?.message||data?.error_description||'Request failed ('+r.status+')');return data}
function sessionUI(){const yes=!!token;$('logout').disabled=busy;$('auth').hidden=yes;$('session').hidden=!yes;$('identity').textContent=yes?'Signed in as '+(user?.user_metadata?.preferred_username||user?.email||'verified user'):'';for(const id of ['save','restore'])$(id).disabled=!yes||busy}
async function auth(signup){if(busy||!configured)return;busy=true;$('login').disabled=$('signup').disabled=true;try{if(!$('auth').reportValidity())return;const email=$('email').value.trim(),password=$('password').value;const result=await request(signup?'/auth/v1/signup':'/auth/v1/token?grant_type=password','POST',{email,password});$('password').value='';if(!result?.access_token){$('status').textContent='Check your email to confirm the account before signing in.';return}token=result.access_token;user=result.user;revision=null;$('status').textContent='Authenticated. Session is held in this page only.'}catch(e){$('status').textContent=e.message}finally{$('password').value='';busy=false;$('login').disabled=$('signup').disabled=!configured;sessionUI()}}
$('auth').onsubmit=e=>{e.preventDefault();auth(false)};$('signup').onclick=()=>auth(true);
$('logout').onclick=async()=>{try{await request('/auth/v1/logout','POST')}catch{}finally{token=null;user=null;revision=null;$('status').textContent='Signed out.';sessionUI()}};
async function readCloud(){const rows=await request('/rest/v1/account_state?select=payload,revision&limit=1');if(!Array.isArray(rows)||rows.length>1)throw Error('Invalid cloud response');return rows[0]||null}
function localPayload(){const state={};for(const k of keys){const v=localStorage.getItem(k);if(v!==null)state[k]=v}return {schema:1,state}}
function validate(p){if(!p||p.schema!==1||!p.state||typeof p.state!=='object'||Array.isArray(p.state))throw Error('Invalid backup');for(const [k,v] of Object.entries(p.state)){if(!keys.includes(k)||typeof v!=='string')throw Error('Unknown backup field');if(k!=='appTheme')JSON.parse(v)}return p.state}
async function action(restore){if(busy||!token)return;busy=true;sessionUI();try{const row=await readCloud();if(restore){if(!row)throw Error('No cloud backup yet');const data=validate(row.payload);if(!confirm('Replace this device’s calculator data with your cloud backup?'))return;const previous=localPayload().state;try{for(const k of keys)if(Object.hasOwn(data,k))localStorage.setItem(k,data[k]);else localStorage.removeItem(k)}catch(e){for(const k of keys)if(Object.hasOwn(previous,k))localStorage.setItem(k,previous[k]);else localStorage.removeItem(k);throw e}revision=row.revision;$('syncStatus').textContent='Restored. Reopen the calculator to load the backup.'}else{if(row&&revision===null&&!confirm('A cloud backup exists. Replace it with this device’s current state?'))return;const expected=revision??row?.revision??0;const result=await request('/rest/v1/rpc/save_account_state','POST',{expected_revision:expected,new_payload:localPayload()});revision=result;$('syncStatus').textContent='Cloud backup saved.'}}catch(e){$('syncStatus').textContent=e.message}finally{busy=false;sessionUI()}}
$('save').onclick=()=>action(false);$('restore').onclick=()=>action(true);

const robloxEnabled = configured && CONFIG.robloxProvider === 'custom:roblox';
const oauthStateKey = 'calc_roblox_pkce';
$('roblox').disabled = !robloxEnabled;
$('robloxStatus').hidden = robloxEnabled;
$('roblox').onclick = async () => {
 if (!robloxEnabled || busy) return;
 try {
  const verifier = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2,'0')).join('');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
  sessionStorage.setItem(oauthStateKey,JSON.stringify({verifier,started:Date.now()}));
  const url = new URL('/auth/v1/authorize', CONFIG.supabaseUrl);
  url.search = new URLSearchParams({
   provider: CONFIG.robloxProvider, redirect_to: location.origin + location.pathname,
   scopes: 'openid profile', code_challenge: challenge, code_challenge_method: 's256'
  });
  location.assign(url);
 } catch (error) {
  $('status').textContent = error.message;
 }
};
async function finishRobloxSignIn(){
 const query = new URLSearchParams(location.search);
 if (!query.has('code') && !query.has('error')) return;
 const code = query.get('code');
 history.replaceState(null,'',location.pathname);
 const pending = sessionStorage.getItem(oauthStateKey);
 sessionStorage.removeItem(oauthStateKey);
 if (!robloxEnabled || !pending) return;
 busy = true;sessionUI();
 try{
  const {verifier,started} = JSON.parse(pending);
  if (!code || typeof verifier !== 'string' || !(Date.now()-started < 600000)) throw Error('Roblox sign-in expired or was canceled. Try again.');
  const result = await request('/auth/v1/token?grant_type=pkce','POST',{auth_code:code,code_verifier:verifier});
  if (!result?.access_token) throw Error('Roblox sign-in did not return a session.');
  token = result.access_token;user = result.user;revision = null;
  $('status').textContent = 'Signed in with Roblox.';
 }catch(error){$('status').textContent=error.message}
 finally{busy=false;sessionUI()}
}
void finishRobloxSignIn();
