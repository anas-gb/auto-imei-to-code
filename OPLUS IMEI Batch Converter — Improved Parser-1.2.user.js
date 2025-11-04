// ==UserScript==

// @name         OPLUS IMEI Batch Converter — Improved Parser

// @namespace    http://tampermonkey.net/

// @version      1.2

// @match        https://one.andro.plus/region.php*

// @grant        GM_download

// @grant        none

// ==/UserScript==

(function () {

    'use strict';

    const DEFAULT_DELAY_MS = 2500;

    const DEFAULT_TIMEOUT_MS = 12000;

    // --- UI ---

    const panel = document.createElement('div');

    panel.style.position = 'fixed';

    panel.style.right = '12px';

    panel.style.top = '60px';

    panel.style.width = '460px';

    panel.style.maxHeight = '82vh';

    panel.style.overflow = 'auto';

    panel.style.zIndex = 2147483647;

    panel.style.background = '#fff';

    panel.style.border = '1px solid #ccc';

    panel.style.boxShadow = '0 8px 24px rgba(0,0,0,0.15)';

    panel.style.padding = '10px';

    panel.style.fontFamily = 'Arial, sans-serif';

    panel.style.fontSize = '13px';

    panel.innerHTML = `

      <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">

        <strong>OPLUS IMEI Batch — Improved</strong>

        <button id="tb_pause" style="margin-left:auto">Pause</button>

        <button id="tb_stop">Stop</button>

      </div>

      <div style="display:flex;gap:8px">

        <textarea id="tb_imeis" placeholder="Paste IMEIs (one per line)" style="width:58%;height:240px;"></textarea>

        <div style="width:42%;display:flex;flex-direction:column;gap:6px">

          <label>Delay (ms) <input id="tb_delay" value="${DEFAULT_DELAY_MS}" style="width:84px"/></label>

          <label>Timeout (ms) <input id="tb_timeout" value="${DEFAULT_TIMEOUT_MS}" style="width:84px"/></label>

          <button id="tb_start">Start</button>

          <button id="tb_reparse">Re-parse Results</button>

          <button id="tb_export">Download TXT</button>

          <button id="tb_clear">Clear Results</button>

          <div style="flex:1;overflow:auto">

            <textarea id="tb_results" readonly style="width:100%;height:150px"></textarea>

          </div>

        </div>

      </div>

      <div style="margin-top:8px;font-size:12px;color:#555">

        Uses page input <code>#sample1</code>, button <code>#ajaxbutton</code>, result in <code>#ajaxres</code>.<br>

        Parser looks for "Your unlock code is:" and common code patterns. Keep delay >=1000ms.

      </div>

    `;

    document.body.appendChild(panel);

    // UI refs

    const imeisTa = panel.querySelector('#tb_imeis');

    const delayInput = panel.querySelector('#tb_delay');

    const timeoutInput = panel.querySelector('#tb_timeout');

    const startBtn = panel.querySelector('#tb_start');

    const reparseBtn = panel.querySelector('#tb_reparse');

    const exportBtn = panel.querySelector('#tb_export');

    const resultsTa = panel.querySelector('#tb_results');

    const pauseBtn = panel.querySelector('#tb_pause');

    const stopBtn = panel.querySelector('#tb_stop');

    const clearBtn = panel.querySelector('#tb_clear');

    let paused = false;

    let stopped = false;

    pauseBtn.addEventListener('click', () => {

        paused = !paused;

        pauseBtn.textContent = paused ? 'Resume' : 'Pause';

    });

    stopBtn.addEventListener('click', () => {

        stopped = true;

        paused = false;

        pauseBtn.textContent = 'Pause';

    });

    clearBtn.addEventListener('click', () => resultsTa.value = '');

    function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

    function setInputValue(el, val) {

        try {

            el.value = val;

            el.dispatchEvent(new Event('input', { bubbles: true }));

            el.dispatchEvent(new Event('change', { bubbles: true }));

        } catch (e) { console.warn('setInputValue', e); }

    }

    // ----- new: robust code extractor -----

    function extractCodeFromText(text) {

        if (!text) return '';

        // normalize whitespace & remove labels repeated

        const txt = text.replace(/\r/g, '\n').replace(/\t/g, ' ').replace(/\u00A0/g, ' ').trim();

        // 1) look for explicit phrase "Your unlock code is: <code>"

        const rePhrase = /Your unlock code is[:\s]*([A-Za-z0-9\-\_]{3,})/i;

        const m1 = txt.match(rePhrase);

        if (m1 && m1[1]) return m1[1].trim();

        // 2) sometimes phrase is on one line, code on the next line

        const lines = txt.split(/\n/).map(l => l.trim()).filter(Boolean);

        for (let i = 0; i < lines.length; i++) {

            if (/Your unlock code is/i.test(lines[i]) && lines[i+1]) {

                // next line likely the code

                const cand = lines[i+1].match(/[A-Za-z0-9\-\_]{3,}/);

                if (cand) return cand[0];

            }

        }

        // 3) find the longest alphanumeric token (digits/letters/hyphen/underscore)

        const tokens = txt.match(/[A-Za-z0-9\-\_]{4,}/g) || [];

        if (tokens.length) {

            // prefer numeric tokens that look like codes (length 4+). pick longest.

            tokens.sort((a,b) => b.length - a.length);

            return tokens[0];

        }

        // 4) fallback: first non-empty line

        if (lines.length) return lines[0];

        return '';

    }

    // Wait for #ajaxres to update (compares snapshot)

    function waitForResult(timeoutMs, lastSnapshot) {

        return new Promise(resolve => {

            const start = Date.now();

            (function poll() {

                const resEl = document.querySelector('#ajaxres');

                let txt = '';

                if (resEl) {

                    // If element contains HTML like <pre> or <code>, use innerText to preserve human text

                    txt = (resEl.innerText || resEl.textContent || '').trim();

                } else {

                    txt = document.body.innerText.replace(/\s+/g,' ').trim();

                }

                if (txt && txt !== lastSnapshot) return resolve(txt);

                if (Date.now() - start > timeoutMs) return resolve('');

                setTimeout(poll, 250);

            })();

        });

    }

    // Re-parse existing results in resultsTa — convert "[i/n] IMEI ... Your unlock code is:" lines into "IMEI => CODE" where possible

    function reparsePanelResults() {

        const old = resultsTa.value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

        const out = [];

        for (const line of old) {

            // typical format: "[1/45] 869192050371819 ... Your unlock code is:"

            const imeiMatch = line.match(/\]?\s*([0-9]{12,20})\b/);

            const codeMatch = line.match(/Your unlock code is[:\s]*([A-Za-z0-9\-\_]{3,})/i);

            if (imeiMatch) {

                const imei = imeiMatch[1];

                let code = codeMatch ? codeMatch[1] : '';

                // if code is not on same line, try to find a token after phrase

                if (!code) {

                    // maybe the original ajaxres had code but panel didn't catch — keep NO_RESULT

                    const alt = (line.split('...').pop()||'').trim();

                    if (alt && /[A-Za-z0-9\-\_]{3,}/.test(alt)) code = (alt.match(/[A-Za-z0-9\-\_]{3,}/)[0]);

                }

                out.push(`${imei} => ${code || 'NO_RESULT'}`);

            } else {

                // keep as-is (Done, etc.)

                out.push(line);

            }

        }

        resultsTa.value = out.join('\n');

    }

    async function runBatch(imes, delayMs, timeoutMs) {

        const inputEl = document.querySelector('#sample1');

        const btnEl = document.querySelector('#ajaxbutton');

        if (!inputEl) { alert('IMEI input (#sample1) not found.'); return; }

        if (!btnEl) { alert('Submit button (#ajaxbutton) not found.'); return; }

        let lastSnapshot = (document.querySelector('#ajaxres')?.innerText || '').trim();

        for (let i = 0; i < imes.length; i++) {

            if (stopped) {

                resultsTa.value += `\nStopped by user. Remaining: ${imes.length - i}\n`;

                break;

            }

            while (paused && !stopped) await sleep(300);

            const imei = imes[i].trim();

            if (!imei) continue;

            resultsTa.value += `[${i+1}/${imes.length}] ${imei} ... `;

            resultsTa.scrollTop = resultsTa.scrollHeight;

            setInputValue(inputEl, imei);

            try { btnEl.click(); } catch (e) { try { btnEl.dispatchEvent(new MouseEvent('click',{bubbles:true})); } catch {} }

            // Wait for updated result text

            const txt = await waitForResult(timeoutMs, lastSnapshot);

            lastSnapshot = (document.querySelector('#ajaxres')?.innerText || lastSnapshot).trim();

            if (!txt) {

                resultsTa.value += `NO_RESULT\n`;

            } else {

                const code = extractCodeFromText(txt) || 'NO_RESULT';

                resultsTa.value += `${code}\n`;

            }

            await sleep(delayMs);

        }

        resultsTa.value += '\nDone.\n';

        exportResults();

        alert('Batch finished — results downloaded and shown in panel.');

    }

    function exportResults() {

        const text = resultsTa.value.trim();

        if (!text) { alert('No results to export'); return; }

        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });

        const url = URL.createObjectURL(blob);

        try {

            if (typeof GM_download === 'function') {

                GM_download({ url: url, name: 'imei_results.txt', saveAs: true });

                setTimeout(()=>URL.revokeObjectURL(url),2000);

                return;

            }

        } catch(e){}

        const a = document.createElement('a');

        a.href = url;

        a.download = 'imei_results.txt';

        document.body.appendChild(a);

        a.click();

        a.remove();

        setTimeout(()=>URL.revokeObjectURL(url),2000);

    }

    startBtn.addEventListener('click', () => {

        stopped = false; paused = false; pauseBtn.textContent = 'Pause';

        const raw = imeisTa.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);

        if (!raw.length) { alert('Paste IMEIs first (one per line).'); return; }

        const delayMs = parseInt(delayInput.value||DEFAULT_DELAY_MS,10) || DEFAULT_DELAY_MS;

        const timeoutMs = parseInt(timeoutInput.value||DEFAULT_TIMEOUT_MS,10) || DEFAULT_TIMEOUT_MS;

        runBatch(raw, delayMs, timeoutMs).catch(e=>{ console.error(e); alert('Batch error — see console.'); });

    });

    reparseBtn.addEventListener('click', () => {

        reparsePanelResults();

        alert('Re-parse complete — panel updated.');

    });

    exportBtn.addEventListener('click', exportResults);

})();