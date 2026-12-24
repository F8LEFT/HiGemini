import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import TurndownService from 'turndown';
import { clickLocatorOsFirst, sendToGemini } from './gemini-sender.mjs';
import { buildHandoffIndexHeader, prependOrReplaceHandoffIndex } from './handoff-indexer.mjs';

const require = createRequire(import.meta.url);
const turndownPluginGfm = require('turndown-plugin-gfm');

function createTurndownService() {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    strongDelimiter: '**',
    hr: '---',
  });

  if (turndownPluginGfm && typeof turndownPluginGfm.gfm === 'function') {
    td.use(turndownPluginGfm.gfm);
  }

  // Collapse multi-paragraph / multiline content inside table cells into valid single-line GFM rows
  td.addRule('cleanTableCell', {
    filter: ['th', 'td'],
    replacement: (content, node) => {
      const parent = node.parentNode;
      const cells = parent && parent.childNodes
        ? Array.from(parent.childNodes).filter((n) => n.nodeName === 'TH' || n.nodeName === 'TD')
        : [];
      const index = cells.indexOf(node);
      const cleaned = String(content || '')
        .replace(/\r?\n+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim()
        .replace(/\|/g, '\\|');
      return `${index === 0 ? '| ' : ' '}${cleaned} |`;
    },
  });

  // Preserve Gemini fenced code blocks with language identifiers
  td.addRule('geminiCodeBlock', {
    filter: (node) => {
      return (
        node.nodeName === 'PRE' &&
        node.querySelector &&
        node.querySelector('code')
      );
    },
    replacement: (content, node) => {
      const codeEl = node.querySelector('code');
      const rawCode = codeEl.textContent || '';
      let lang = '';
      const cls = `${codeEl.getAttribute('class') || ''} ${node.getAttribute('class') || ''}`;
      const match = cls.match(/language-([a-zA-Z0-9_+#-]+)/i);
      if (match) {
        lang = match[1].toLowerCase();
      } else if (node.getAttribute('data-lang')) {
        lang = node.getAttribute('data-lang');
      } else if (codeEl.getAttribute('data-lang')) {
        lang = codeEl.getAttribute('data-lang');
      }
      const trimmed = rawCode.replace(/\n$/, '');
      const fence = trimmed.includes('```') ? '````' : '```';
      return `\n\n${fence}${lang}\n${trimmed}\n${fence}\n\n`;
    },
  });

  // Preserve inline bridge asset images cleanly
  td.addRule('bridgeLocalAsset', {
    filter: 'img',
    replacement: (_, node) => {
      const src = node.getAttribute('src') || '';
      const alt = (node.getAttribute('alt') || '设计图').replace(/[\[\]]/g, '');
      if (!src) return '';
      return `\n\n![${alt}](${src})\n\n`;
    },
  });

  return td;
}

/**
 * Converts clean HTML snippet to GFM Markdown (tables, fenced code blocks, headings, images).
 */
export function htmlToGfmMarkdown(html) {
  const td = createTurndownService();
  return td.turndown(String(html || '')).replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export function formatSpecTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

async function getResponseSnapshot(page, selectors) {
  const modelSelectors = selectors.gemini?.modelResponse || ['model-response'];
  const contentSelectors = selectors.gemini?.responseContent || ['.markdown'];
  const drSelectors = selectors.gemini?.deepResearchPanel || ['deep-research-immersive-panel'];
  const stopSelectors = selectors.gemini?.stopButton || [];
  const sendSelectors = selectors.gemini?.sendButton || [];

  return page.evaluate(
    ({ mSels, cSels, drSels, stopSels, sendSels }) => {
      const isVisible = (el) => {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 || rect.height > 0;
      };

      const isGenerating = stopSels.some((sel) => {
        try {
          return Array.from(document.querySelectorAll(sel)).some(isVisible);
        } catch {
          return false;
        }
      });

      const sendReady = sendSels.some((sel) => {
        try {
          return Array.from(document.querySelectorAll(sel)).some(
            (el) => isVisible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true'
          );
        } catch {
          return false;
        }
      });

      let responses = [];
      for (const sel of mSels) {
        try {
          const found = document.querySelectorAll(sel);
          if (found.length > 0) {
            responses = Array.from(found);
            break;
          }
        } catch {}
      }

      if (responses.length === 0) {
        for (const sel of drSels) {
          try {
            const visibleDr = Array.from(document.querySelectorAll(sel)).filter((el) => {
              if (!isVisible(el)) return false;
              const r = el.getBoundingClientRect();
              return r.width > 120 && r.height > 120;
            });
            if (visibleDr.length > 0) {
              responses = [visibleDr[visibleDr.length - 1]];
              break;
            }
          } catch {}
        }
      }

      if (responses.length === 0) {
        return { count: 0, textLen: 0, imgCount: 0, imagesReady: true, isGenerating, sendReady };
      }

      const last = responses[responses.length - 1];
      let contentEl = last;
      for (const sel of cSels) {
        try {
          const found = last.querySelector(sel);
          if (found) {
            contentEl = found;
            break;
          }
        } catch {}
      }

      const imgs = Array.from(contentEl.querySelectorAll('img'));
      const imagesReady = imgs.every((img) => img.complete && img.naturalWidth > 0);
      return {
        count: responses.length,
        textLen: (contentEl.innerText || '').length,
        imgCount: imgs.length,
        imagesReady,
        isGenerating,
        sendReady,
      };
    },
    { mSels: modelSelectors, cSels: contentSelectors, drSels: drSelectors, stopSels: stopSelectors, sendSels: sendSelectors }
  );
}

/**
 * Waits until Gemini finishes streaming and the last response text & images stay stable.
 */
export async function waitForStreamSettled(page, selectors, harvesterConfig = {}, options = {}) {
  const stableMs = harvesterConfig.streamStableMs ?? 1500;
  const pollMs = harvesterConfig.streamPollIntervalMs ?? 300;
  const maxWaitMs = harvesterConfig.streamMaxWaitMs ?? 300000;
  const minResponseCount = options.minResponseCount ?? 1;

  const deadline = Date.now() + maxWaitMs;
  let lastSig = '';
  let stableSince = 0;

  while (Date.now() < deadline) {
    const snap = await getResponseSnapshot(page, selectors);
    const ready =
      snap.count >= minResponseCount &&
      snap.textLen > 0 &&
      !snap.isGenerating &&
      snap.imagesReady;

    const sig = `${snap.count}:${snap.textLen}:${snap.imgCount}:${snap.imagesReady}`;
    if (ready && sig === lastSig) {
      if (stableSince === 0) stableSince = Date.now();
      if (Date.now() - stableSince >= stableMs) {
        return snap;
      }
    } else {
      lastSig = sig;
      stableSince = ready ? Date.now() : 0;
    }

    await new Promise((r) => setTimeout(r, pollMs));
  }

  throw new Error('等待 Gemini 回复完成超时，请确认回复已生成完毕后重试');
}

/**
 * Extracts the latest model response: lossless full-res PNGs, SVGs (+ PNG copies), and cleaned HTML.
 */
export async function extractLastResponseFromDom(page, selectors, minDim = 64, timestamp = Date.now()) {
  const modelSelectors = selectors.gemini?.modelResponse || ['model-response'];
  const contentSelectors = selectors.gemini?.responseContent || ['.markdown'];
  const drSelectors = selectors.gemini?.deepResearchPanel || ['deep-research-immersive-panel'];
  const noiseSelectors = selectors.gemini?.responseNoise || [];

  return page.evaluate(
    async ({ mSels, cSels, drSels, nSels, minDimension, ts }) => {
      const isPanelVisible = (el) => {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 120 && rect.height > 120;
      };

      // Priority 1: If a visible Deep Research report panel is open, harvest it directly as the primary spec
      let source = 'model_response';
      let contentEl = null;
      for (const sel of drSels) {
        try {
          const panels = Array.from(document.querySelectorAll(sel)).filter(isPanelVisible);
          if (panels.length === 0) continue;
          const panel = panels[panels.length - 1];
          let foundContent = null;
          for (const cSel of cSels) {
            try {
              const candidate = panel.querySelector(cSel);
              if (candidate && (candidate.innerText || '').trim().length > 0) {
                foundContent = candidate;
                break;
              }
            } catch {}
          }
          if (!foundContent && (panel.innerText || '').trim().length > 0) {
            foundContent = panel;
          }
          if (foundContent) {
            contentEl = foundContent;
            source = 'deep_research_panel';
            break;
          }
        } catch {}
      }

      // Priority 2: Standard latest <model-response>
      if (!contentEl) {
        let responses = [];
        for (const sel of mSels) {
          try {
            const found = document.querySelectorAll(sel);
            if (found.length > 0) {
              responses = Array.from(found);
              break;
            }
          } catch {}
        }
        if (responses.length === 0) {
          return { error: '未找到任何 Gemini 模型回复节点，请先在网页端产生至少一条回复' };
        }

        const last = responses[responses.length - 1];
        contentEl = last;
        for (const sel of cSels) {
          try {
            const found = last.querySelector(sel);
            if (found) {
              contentEl = found;
              break;
            }
          } catch {}
        }
      }

      function arrayBufferToBase64(buffer) {
        const bytes = new Uint8Array(buffer);
        const chunk = 0x8000;
        let binary = '';
        for (let i = 0; i < bytes.length; i += chunk) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return btoa(binary);
      }

      async function extractImgData(img) {
        const src = img.currentSrc || img.src || '';
        const width = img.naturalWidth || 0;
        const height = img.naturalHeight || 0;
        if (!src || width < minDimension || height < minDimension) return null;

        // 1. Prefer raw fetch for lossless original bytes
        try {
          const resp = await fetch(src, { credentials: 'include' });
          if (resp.ok) {
            const contentType = resp.headers.get('content-type') || 'image/png';
            const buf = await resp.arrayBuffer();
            if (buf.byteLength > 0) {
              let ext = 'png';
              if (/jpe?g/i.test(contentType)) ext = 'jpg';
              else if (/webp/i.test(contentType)) ext = 'webp';
              else if (/gif/i.test(contentType)) ext = 'gif';
              return {
                base64: arrayBufferToBase64(buf),
                ext,
                width,
                height,
                alt: img.alt || '设计图',
              };
            }
          }
        } catch {
          // Fall through to offscreen canvas
        }

        // 2. Fallback: full naturalWidth x naturalHeight offscreen canvas
        try {
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/png');
          const comma = dataUrl.indexOf(',');
          return {
            base64: comma >= 0 ? dataUrl.slice(comma + 1) : '',
            ext: 'png',
            width,
            height,
            alt: img.alt || '设计图',
          };
        } catch {
          return null;
        }
      }

      async function rasterizeSvgToPng(svgText, width, height) {
        try {
          const scale = 2;
          const w = Math.max(200, Math.round(width || 800));
          const h = Math.max(120, Math.round(height || 500));
          const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
          const blobUrl = URL.createObjectURL(blob);
          try {
            const img = new Image();
            await new Promise((resolve, reject) => {
              img.onload = resolve;
              img.onerror = reject;
              img.src = blobUrl;
            });
            const canvas = document.createElement('canvas');
            canvas.width = w * scale;
            canvas.height = h * scale;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL('image/png');
            const comma = dataUrl.indexOf(',');
            return comma >= 0 ? dataUrl.slice(comma + 1) : '';
          } finally {
            URL.revokeObjectURL(blobUrl);
          }
        } catch {
          return '';
        }
      }

      // Clone content DOM to strip UI noise and annotate media placeholders safely
      const clone = contentEl.cloneNode(true);
      const liveImgs = Array.from(contentEl.querySelectorAll('img'));
      const cloneImgs = Array.from(clone.querySelectorAll('img'));
      const liveSvgs = Array.from(contentEl.querySelectorAll('svg'));
      const cloneSvgs = Array.from(clone.querySelectorAll('svg'));

      // Annotate Gemini <code-block> language onto nested <pre>/<code> before stripping decoration
      Array.from(clone.querySelectorAll('code-block')).forEach((cb) => {
        const header = cb.querySelector('.code-block-decoration span, .code-block-decoration, [class*="lang"]');
        const lang = header ? (header.textContent || '').trim().split(/\s+/)[0] : '';
        const pre = cb.querySelector('pre');
        const code = cb.querySelector('code');
        if (lang && /^[a-zA-Z0-9_+#-]+$/.test(lang)) {
          if (pre) pre.setAttribute('data-lang', lang.toLowerCase());
          if (code && !/language-/i.test(code.className || '')) {
            code.setAttribute('data-lang', lang.toLowerCase());
          }
        }
      });

      const assets = [];
      let assetIdx = 0;

      // Mark and extract bitmaps
      for (let i = 0; i < liveImgs.length && i < cloneImgs.length; i += 1) {
        const liveImg = liveImgs[i];
        const cloneImg = cloneImgs[i];
        const insideNoise = nSels.some((sel) => {
          try { return Boolean(liveImg.closest(sel)); } catch { return false; }
        });
        if (insideNoise) {
          cloneImg.remove();
          continue;
        }
        const extracted = await extractImgData(liveImg);
        if (!extracted || !extracted.base64) {
          if ((liveImg.naturalWidth || 0) < minDimension || (liveImg.naturalHeight || 0) < minDimension) {
            cloneImg.remove();
          }
          continue;
        }
        assetIdx += 1;
        const filename = `turn-${ts}-${assetIdx}.${extracted.ext}`;
        assets.push({
          type: 'image',
          filename,
          base64: extracted.base64,
          width: extracted.width,
          height: extracted.height,
        });
        cloneImg.setAttribute('src', `./assets/${filename}`);
        cloneImg.setAttribute('alt', extracted.alt || `设计图 ${assetIdx}`);
      }

      // Mark and extract large SVGs (diagrams / Mermaid)
      for (let i = 0; i < liveSvgs.length && i < cloneSvgs.length; i += 1) {
        const liveSvg = liveSvgs[i];
        const cloneSvg = cloneSvgs[i];
        const insideNoise = nSels.some((sel) => {
          try { return Boolean(liveSvg.closest(sel)); } catch { return false; }
        });
        if (insideNoise) {
          cloneSvg.remove();
          continue;
        }
        const rect = liveSvg.getBoundingClientRect();
        const width = Math.round(rect.width || Number(liveSvg.getAttribute('width')) || 0);
        const height = Math.round(rect.height || Number(liveSvg.getAttribute('height')) || 0);
        if (width < minDimension || height < minDimension) {
          cloneSvg.remove();
          continue;
        }

        const svgClone = liveSvg.cloneNode(true);
        if (!svgClone.getAttribute('xmlns')) {
          svgClone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        }
        if (!svgClone.getAttribute('width')) svgClone.setAttribute('width', String(width));
        if (!svgClone.getAttribute('height')) svgClone.setAttribute('height', String(height));
        const serializer = new XMLSerializer();
        const svgText = serializer.serializeToString(svgClone);

        assetIdx += 1;
        const svgFilename = `turn-${ts}-${assetIdx}.svg`;
        const pngFilename = `turn-${ts}-${assetIdx}.png`;
        const pngBase64 = await rasterizeSvgToPng(svgText, width, height);

        assets.push({
          type: 'svg',
          filename: svgFilename,
          svgText,
          pngFilename: pngBase64 ? pngFilename : '',
          pngBase64,
          width,
          height,
        });

        const imgReplacement = document.createElement('img');
        imgReplacement.setAttribute('src', `./assets/${pngBase64 ? pngFilename : svgFilename}`);
        imgReplacement.setAttribute('alt', `架构图 ${assetIdx}`);
        cloneSvg.replaceWith(imgReplacement);
      }

      // Strip UI noise elements
      for (const sel of nSels) {
        try {
          clone.querySelectorAll(sel).forEach((el) => el.remove());
        } catch {}
      }

      return {
        html: clone.innerHTML,
        assets,
        source,
      };
    },
    { mSels: modelSelectors, cSels: contentSelectors, drSels: drSelectors, nSels: noiseSelectors, minDimension: minDim, ts: timestamp }
  );
}

const MONACO_LANG_TO_EXT = {
  html: 'html',
  typescriptreact: 'tsx',
  tsx: 'tsx',
  typescript: 'ts',
  javascriptreact: 'jsx',
  jsx: 'jsx',
  javascript: 'js',
  css: 'css',
  scss: 'scss',
  json: 'json',
  python: 'py',
  markdown: 'md',
  sql: 'sql',
  yaml: 'yml',
  yml: 'yml',
  xml: 'xml',
  svg: 'svg',
  shell: 'sh',
  bash: 'sh',
};

export function inferCanvasExtension({ title = '', langId = '', isCode = false, rawText = '' } = {}) {
  const extMatch = String(title || '').trim().match(/\.([a-zA-Z0-9]{1,8})$/);
  if (extMatch) {
    return extMatch[1].toLowerCase();
  }
  const normalizedLang = String(langId || '').trim().toLowerCase();
  if (normalizedLang && MONACO_LANG_TO_EXT[normalizedLang]) {
    return MONACO_LANG_TO_EXT[normalizedLang];
  }
  if (isCode) {
    const text = String(rawText || '');
    if (/<!DOCTYPE html|<html/i.test(text)) return 'html';
    if (/^export\s+|import\s+.*from\s+['"]react/m.test(text)) return 'tsx';
    if (/^const\s+|^function\s+|^import\s+/m.test(text)) return 'js';
    if (/^\s*[.#a-zA-Z][^{]*\{[^}]*:/m.test(text)) return 'css';
    return 'txt';
  }
  return 'md';
}

export async function extractCanvasFromDom(page, selectors, options = {}) {
  const osContext = options?.osContext || null;
  const modelSels = selectors.gemini?.modelResponse || ['model-response'];
  const panelSels = selectors.gemini?.canvasPanel || [];
  const drSels = selectors.gemini?.deepResearchPanel || ['deep-research-immersive-panel'];
  const contentSels = selectors.gemini?.canvasContent || [];
  const titleSels = selectors.gemini?.canvasTitle || [];
  const codeTabSels = selectors.gemini?.canvasCodeTabButton || [];
  const previewTabSels = selectors.gemini?.canvasPreviewTabButton || [];
  if (panelSels.length === 0) return null;

  const readCanvasSnapshot = async () => page.evaluate(
    ({ mSels, pSels, drSels: deepResearchSels, cSels, tSels }) => {
      const isVisible = (el) => {
        if (!el) return false;
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
        const r = el.getBoundingClientRect();
        return r.width > 120 && r.height > 120;
      };
      const isInlineSelector = (sel) => /inline-preview|immersive-entry-chip/i.test(sel);
      const isDeepResearchContainer = (el) => {
        if (!el) return false;
        if (/^deep-research/i.test(el.tagName || '')) return true;
        return deepResearchSels.some((drSel) => {
          try {
            if (typeof el.matches === 'function' && el.matches(drSel)) return true;
            if (typeof el.querySelectorAll === 'function' && Array.from(el.querySelectorAll(drSel)).some(isVisible)) {
              return true;
            }
            return false;
          } catch {
            return false;
          }
        });
      };

      // Lock onto the latest <model-response> when present so stale Canvas cards
      // from earlier turns never leak into non-Canvas follow-up replies.
      let responses = [];
      let modelSelector = '';
      for (const sel of mSels) {
        try {
          const found = document.querySelectorAll(sel);
          if (found.length > 0) {
            responses = Array.from(found);
            modelSelector = sel;
            break;
          }
        } catch {}
      }

      let panel = null;
      let panelSelector = '';
      let panelInLastResponse = false;

      if (responses.length > 0) {
        const lastResponse = responses[responses.length - 1];
        const hasCanvasMarker = pSels.some((sel) => {
          try {
            if (typeof lastResponse.querySelector === 'function' && lastResponse.querySelector(sel)) {
              return true;
            }
            if (typeof lastResponse.querySelectorAll === 'function' && lastResponse.querySelectorAll(sel).length > 0) {
              return true;
            }
            return false;
          } catch {
            return false;
          }
        });
        if (!hasCanvasMarker) {
          return { panelFound: false, panelSelector: '', modelSelector: '', panelInLastResponse: false, data: null };
        }

        // 1. Prefer inline Canvas panels strictly inside lastResponse
        for (const sel of pSels) {
          try {
            const list = typeof lastResponse.querySelectorAll === 'function'
              ? Array.from(lastResponse.querySelectorAll(sel)).filter((el) => isVisible(el) && !isDeepResearchContainer(el))
              : [];
            if (list.length > 0) {
              panel = list[list.length - 1];
              panelSelector = sel;
              panelInLastResponse = true;
              break;
            }
          } catch {}
        }

        // 2. Wide-screen desktop fallback: allow non-inline side immersive panel ONLY because
        //    lastResponse itself contains a Canvas marker/entry chip.
        if (!panel) {
          for (const sel of pSels) {
            if (isInlineSelector(sel)) continue;
            try {
              const matches = Array.from(document.querySelectorAll(sel)).filter((el) => isVisible(el) && !isDeepResearchContainer(el));
              if (matches.length > 0) {
                panel = matches[matches.length - 1];
                panelSelector = sel;
                panelInLastResponse = false;
                break;
              }
            } catch {}
          }
        }
      } else {
        // Standalone fallback when no model-response wrapper exists
        for (const sel of pSels) {
          try {
            const matches = Array.from(document.querySelectorAll(sel)).filter((el) => isVisible(el) && !isDeepResearchContainer(el));
            if (matches.length > 0) {
              panel = matches[matches.length - 1];
              panelSelector = sel;
              break;
            }
          } catch {}
        }
      }

      if (!panel) {
        return { panelFound: false, panelSelector: '', modelSelector: '', panelInLastResponse: false, data: null };
      }

      let title = '';
      for (const sel of tSels) {
        try {
          const el = panel.querySelector(sel) || document.querySelector(sel);
          if (el) {
            title = (el.value !== undefined ? el.value : el.textContent || '').trim();
            if (title) break;
          }
        } catch {}
      }

      // Priority 1: Lossless Monaco editor model (works even in Preview mode when xap-code-editor is hidden)
      try {
        if (typeof window !== 'undefined' && typeof window.monaco !== 'undefined' && window.monaco?.editor?.getModels) {
          const models = window.monaco.editor.getModels();
          if (Array.isArray(models) && models.length > 0) {
            for (let i = models.length - 1; i >= 0; i -= 1) {
              const m = models[i];
              const val = (typeof m?.getValue === 'function' ? m.getValue() : '').trim();
              if (val.length > 0) {
                const langId = typeof m?.getLanguageId === 'function' ? String(m.getLanguageId() || '') : '';
                const isCode = !/^(markdown|plaintext)$/i.test(langId);
                return {
                  panelFound: true,
                  panelSelector,
                  modelSelector,
                  panelInLastResponse,
                  data: { title, langId, isCode, rawText: val, rawHtml: '' },
                };
              }
            }
          }
        }
      } catch {}

      // Priority 2: Visible non-placeholder DOM content fallback
      let contentEl = null;
      for (const sel of cSels) {
        try {
          const el = panel.querySelector(sel);
          if (!el) continue;
          const cls = String(el.className || '');
          if (/\bhidden\b/i.test(cls)) continue;
          const text = (el.value !== undefined ? el.value : el.innerText || '').trim();
          if (text.length > 0 && !/^<?\s*Loading\.\.\.\s*$/i.test(text)) {
            contentEl = el;
            break;
          }
        } catch {}
      }
      if (!contentEl) {
        return { panelFound: true, panelSelector, modelSelector, panelInLastResponse, data: null };
      }

      const isCode = /code-immersive|xap-code-editor|view-lines|cm-content|pre/i.test(`${panel.tagName} ${contentEl.tagName} ${contentEl.className}`);
      const rawText = (contentEl.value !== undefined ? contentEl.value : contentEl.innerText || '').trim();
      const rawHtml = contentEl.innerHTML || '';
      if (!rawText) {
        return { panelFound: true, panelSelector, modelSelector, panelInLastResponse, data: null };
      }

      return {
        panelFound: true,
        panelSelector,
        modelSelector,
        panelInLastResponse,
        data: { title, langId: '', isCode, rawText, rawHtml },
      };
    },
    { mSels: modelSels, pSels: panelSels, drSels: drSels, cSels: contentSels, tSels: titleSels }
  ).catch(() => ({ panelFound: false, panelSelector: '', modelSelector: '', panelInLastResponse: false, data: null }));

  const firstVisibleTab = async (panelLoc, tabSels) => {
    if (!panelLoc || tabSels.length === 0) return null;
    for (const sel of tabSels) {
      try {
        const loc = panelLoc.locator(sel).first();
        if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) {
          return loc;
        }
      } catch {}
    }
    return null;
  };

  // Step A: Direct read (zero overhead when Monaco is already loaded)
  const initial = await readCanvasSnapshot();
  if (initial.data) {
    return {
      ...initial.data,
      ext: inferCanvasExtension(initial.data),
    };
  }

  // Step B: If an inline Canvas panel is visible in Preview mode with lazy-loaded Monaco,
  // temporarily click the Code tab to trigger Monaco load, poll up to 3s, then restore Preview.
  if (initial.panelFound && initial.panelSelector && typeof page.locator === 'function' && codeTabSels.length > 0) {
    const panelLoc = (initial.panelInLastResponse && initial.modelSelector)
      ? page.locator(initial.modelSelector).last().locator(initial.panelSelector).last()
      : page.locator(initial.panelSelector).last();
    const codeTab = await firstVisibleTab(panelLoc, codeTabSels);
    if (codeTab) {
      const previewTab = await firstVisibleTab(panelLoc, previewTabSels);
      try {
        await clickLocatorOsFirst(codeTab, osContext, {
          cdpTimeoutMs: 2500,
          allowDomClickFallback: true,
          scrollIntoViewIfNeeded: true,
        });
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 150));
          const snap = await readCanvasSnapshot();
          if (snap.data) {
            return {
              ...snap.data,
              ext: inferCanvasExtension(snap.data),
            };
          }
        }
      } catch {
        // Ignore transient tab toggle errors
      } finally {
        if (previewTab) {
          await clickLocatorOsFirst(previewTab, osContext, {
            cdpTimeoutMs: 2000,
            allowDomClickFallback: true,
            scrollIntoViewIfNeeded: true,
          }).catch(() => {});
        }
      }
    }
  }

  return null;
}

/**
 * Saves harvested assets, Markdown spec files, and optional Canvas artifact to disk.
 * Exported for unit testing without Playwright.
 */
export function writeHarvestArtifacts(specsDir, markdown, assets = [], now = new Date(), canvasArtifact = null, options = {}) {
  const assetsDir = path.join(specsDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });

  const writtenAssetNames = [];
  const handoffAssetNames = [];

  for (const asset of assets) {
    if (asset.type === 'image' && asset.base64) {
      const target = path.join(assetsDir, asset.filename);
      fs.writeFileSync(target, Buffer.from(asset.base64, 'base64'));
      writtenAssetNames.push(asset.filename);
      handoffAssetNames.push(asset.filename);
    } else if (asset.type === 'svg' && asset.svgText) {
      const svgTarget = path.join(assetsDir, asset.filename);
      fs.writeFileSync(svgTarget, asset.svgText, 'utf8');
      writtenAssetNames.push(asset.filename);
      if (asset.pngFilename && asset.pngBase64) {
        const pngTarget = path.join(assetsDir, asset.pngFilename);
        fs.writeFileSync(pngTarget, Buffer.from(asset.pngBase64, 'base64'));
        writtenAssetNames.push(asset.pngFilename);
        handoffAssetNames.push(asset.pngFilename);
      } else {
        handoffAssetNames.push(asset.filename);
      }
    }
  }

  const stamp = formatSpecTimestamp(now);
  const specFilename = `spec-${stamp}.md`;
  const specPath = path.join(specsDir, specFilename);
  const latestSpecPath = path.join(specsDir, 'latest-spec.md');

  let canvasInfo = {};
  let bodyMarkdown = markdown;
  if (canvasArtifact && typeof canvasArtifact.content === 'string' && canvasArtifact.content.trim().length > 0) {
    const ext = String(canvasArtifact.ext || 'md').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'md';
    const canvasFilename = `canvas-${stamp}.${ext}`;
    const canvasPath = path.join(specsDir, canvasFilename);
    const latestCanvasPath = path.join(specsDir, `latest-canvas.${ext}`);
    fs.writeFileSync(canvasPath, canvasArtifact.content, 'utf8');
    fs.writeFileSync(latestCanvasPath, canvasArtifact.content, 'utf8');
    canvasInfo = {
      canvasFilename,
      canvasPath,
      canvasRelPath: `.antigravity/specs/${canvasFilename}`,
      canvasTitle: canvasArtifact.title || '',
    };
    const titleSuffix = canvasInfo.canvasTitle ? `（${canvasInfo.canvasTitle}）` : '';
    const headerNote = `> 🎨 关联 Canvas 原型产物：\`${canvasInfo.canvasRelPath}\`${titleSuffix}\n\n`;
    bodyMarkdown = `${headerNote}${markdown}`;
  }

  const specRelPath = `.antigravity/specs/${specFilename}`;
  const assetRelPaths = handoffAssetNames.map((n) => `.antigravity/specs/assets/${n}`);
  const indexHeader = buildHandoffIndexHeader({
    workspaceRoot: options?.workspaceRoot || '',
    sourceSpecRelPath: specRelPath,
    canvasRelPath: canvasInfo.canvasRelPath || '',
    assetRelPaths,
    markdown: bodyMarkdown,
    manifest: options?.manifest,
  });
  const finalMarkdown = prependOrReplaceHandoffIndex(bodyMarkdown, indexHeader);

  fs.writeFileSync(specPath, finalMarkdown, 'utf8');
  fs.writeFileSync(latestSpecPath, finalMarkdown, 'utf8');

  return {
    specFilename,
    specPath,
    latestSpecPath,
    writtenAssetNames,
    handoffAssetNames,
    specRelPath,
    assetRelPaths,
    ...canvasInfo,
  };
}

export async function ensureDeepResearchPanelReady(page, selectors, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(200, options.timeoutMs) : 5000;
  const pollMs = Number.isFinite(options.pollMs) ? Math.max(20, options.pollMs) : 150;
  const osContext = options?.osContext || null;
  const modelSels = selectors.gemini?.modelResponse || ['model-response'];
  const contentSels = selectors.gemini?.responseContent || ['.markdown'];
  const drSels = selectors.gemini?.deepResearchPanel || ['deep-research-immersive-panel'];
  const cardSels = selectors.gemini?.deepResearchCard || ['gem-processing-card'];
  const openBtnSels = selectors.gemini?.deepResearchOpenButton || ['gem-button.open-button button'];

  const inspectState = async () => page.evaluate(
    ({ mSels, drSels: deepResearchSels, cSels, cardSels: processingCardSels }) => {
      const isVisible = (el) => {
        if (!el) return false;
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
        const r = el.getBoundingClientRect();
        return r.width > 120 && r.height > 120;
      };

      // 1. Check if a Deep Research report panel is already open
      for (const sel of deepResearchSels) {
        try {
          const panels = Array.from(document.querySelectorAll(sel)).filter(isVisible);
          if (panels.length > 0) {
            const panel = panels[panels.length - 1];
            const hasContent = cSels.some((cSel) => {
              try {
                const candidate = panel.querySelector(cSel);
                return Boolean(candidate && (candidate.innerText || '').trim().length > 0);
              } catch {
                return false;
              }
            }) || (panel.innerText || '').trim().length > 0;
            return { state: 'panel_open', hasContent, modelSelector: '' };
          }
        } catch {}
      }

      // 2. Inspect strictly the latest <model-response> for a processing card
      let responses = [];
      let modelSelector = '';
      for (const sel of mSels) {
        try {
          const found = document.querySelectorAll(sel);
          if (found.length > 0) {
            responses = Array.from(found);
            modelSelector = sel;
            break;
          }
        } catch {}
      }
      if (responses.length === 0) return { state: 'none', hasContent: false, modelSelector: '' };

      const lastResponse = responses[responses.length - 1];
      let card = null;
      for (const sel of processingCardSels) {
        try {
          const cards = typeof lastResponse.querySelectorAll === 'function'
            ? Array.from(lastResponse.querySelectorAll(sel))
            : [];
          if (cards.length > 0) {
            card = cards[cards.length - 1];
            break;
          }
        } catch {}
      }
      if (!card) return { state: 'none', hasContent: false, modelSelector: '' };

      const isCompleted = /\bcompleted\b/i.test(String(card.className || ''))
        || Boolean(card.querySelector?.('gem-button.open-button button, .actions button'));
      return {
        state: isCompleted ? 'card_completed' : 'card_in_progress',
        hasContent: false,
        modelSelector,
      };
    },
    { mSels: modelSels, drSels, cSels: contentSels, cardSels }
  ).catch(() => ({ state: 'none', hasContent: false, modelSelector: '' }));

  const initial = await inspectState();
  if (initial.state === 'panel_open') return { status: 'already_open' };
  if (initial.state === 'none') return { status: 'none' };
  if (initial.state === 'card_in_progress') {
    throw new Error('Deep Research 仍在研究中，请等待报告生成完成后再点击回传');
  }

  // state === 'card_completed': click the Open button inside the latest <model-response>
  const lastLoc = initial.modelSelector && typeof page.locator === 'function'
    ? page.locator(initial.modelSelector).last()
    : null;
  let openBtn = null;
  if (lastLoc) {
    for (const sel of openBtnSels) {
      try {
        const loc = lastLoc.locator(sel).first();
        if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) {
          openBtn = loc;
          break;
        }
      } catch {}
    }
  }
  if (!openBtn) {
    throw new Error('未找到 Deep Research 报告的 Open 按钮，请手动点开报告后重试');
  }

  await clickLocatorOsFirst(openBtn, osContext, {
    cdpTimeoutMs: 2500,
    allowDomClickFallback: true,
    scrollIntoViewIfNeeded: true,
  });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    const snap = await inspectState();
    if (snap.state === 'panel_open' && snap.hasContent) {
      return { status: 'opened' };
    }
  }

  throw new Error('已尝试打开 Deep Research 报告但加载超时，请手动点击 Open 后重试');
}

/**
 * Full right -> left harvest flow: optional summarize turn -> stream settled check ->
 * lossless image/SVG + optional Canvas panel extraction -> GFM Markdown -> disk persistence.
 */
export async function harvestLatestResponse(page, options, deps) {
  const { workspaceRoot, config, selectors, promptsConfig, activeSession, onStateChanged, onProgress } = deps;
  const emitProgress = (msg) => {
    if (typeof onProgress === 'function') onProgress(msg);
  };
  const summarizeFirst = Boolean(options?.summarizeFirst);
  const rawViewportOrigin = options?.viewportOrigin;
  const viewportOrigin = rawViewportOrigin
    && Number.isFinite(Number(rawViewportOrigin.x))
    && Number.isFinite(Number(rawViewportOrigin.y))
    ? { x: Number(rawViewportOrigin.x), y: Number(rawViewportOrigin.y) }
    : null;
  const osInteractionEnabled = Boolean(config?.sender?.osPaste === true);
  const platform = deps.platform || process.platform;
  const allowedOsPasteApps = Array.isArray(deps.allowedOsPasteApps) && deps.allowedOsPasteApps.length > 0
    ? deps.allowedOsPasteApps
    : (Array.isArray(config?.tiling?.antigravityProcessNames) && config.tiling.antigravityProcessNames.length > 0
        ? config.tiling.antigravityProcessNames
        : ['Antigravity']);
  const osContext = {
    osInteractionEnabled,
    platform,
    allowedApps: allowedOsPasteApps,
    viewportOrigin,
    ...(typeof deps.triggerOsClickAt === 'function' ? { triggerOsClickAtFn: deps.triggerOsClickAt } : {}),
    ...(typeof deps.triggerOsMoveTo === 'function' ? { triggerOsMoveToFn: deps.triggerOsMoveTo } : {}),
    ...(typeof deps.triggerOsKeyCode === 'function' ? { triggerOsKeyCodeFn: deps.triggerOsKeyCode } : {}),
    ...(typeof deps.triggerOsPasteShortcut === 'function' ? { triggerOsPasteShortcutFn: deps.triggerOsPasteShortcut } : {}),
  };
  const specsDir = path.join(workspaceRoot, '.antigravity', 'specs');

  let minResponseCount = 1;
  if (summarizeFirst) {
    emitProgress('⏳ 正在发送多轮汇总指令...');
    const beforeSnap = await getResponseSnapshot(page, selectors);
    minResponseCount = beforeSnap.count + 1;
    await sendToGemini(
      page,
      { images: [], ...(viewportOrigin ? { viewportOrigin } : {}) },
      {
        workspaceRoot,
        config,
        selectors,
        promptsConfig,
        activeSession,
        onStateChanged,
        rawTextOverride: promptsConfig.summarizeTemplate,
        skipSessionRouting: true,
        autoSubmit: true,
        syncGlobal: Boolean(deps.syncGlobal),
        allowedOsPasteApps,
        platform,
        ...(typeof deps.writeClipboardText === 'function' ? { writeClipboardText: deps.writeClipboardText } : {}),
        ...(typeof deps.triggerOsClickAt === 'function' ? { triggerOsClickAt: deps.triggerOsClickAt } : {}),
        ...(typeof deps.triggerOsMoveTo === 'function' ? { triggerOsMoveTo: deps.triggerOsMoveTo } : {}),
        ...(typeof deps.triggerOsKeyCode === 'function' ? { triggerOsKeyCode: deps.triggerOsKeyCode } : {}),
        ...(typeof deps.triggerOsPasteShortcut === 'function' ? { triggerOsPasteShortcut: deps.triggerOsPasteShortcut } : {}),
      }
    );
  }

  emitProgress(summarizeFirst ? '⏳ 正在等待汇总完成...' : '⏳ 正在等待 Gemini 输出完成...');
  await waitForStreamSettled(page, selectors, config.harvester, { minResponseCount });

  emitProgress('📖 正在检测报告视图...');
  await ensureDeepResearchPanelReady(page, selectors, { osContext });

  emitProgress('📦 正在无损提取原图、Canvas 与规范...');
  const minDim = config.harvester?.minImageDimensionPx ?? 64;
  const extracted = await extractLastResponseFromDom(page, selectors, minDim, Date.now());
  if (extracted?.error) {
    throw new Error(extracted.error);
  }

  const rawCanvas = extracted.source === 'deep_research_panel'
    ? null
    : await extractCanvasFromDom(page, selectors, { osContext });
  const canvasArtifact = rawCanvas
    ? {
        title: rawCanvas.title,
        ext: rawCanvas.ext,
        content: rawCanvas.isCode ? rawCanvas.rawText : htmlToGfmMarkdown(rawCanvas.rawHtml || rawCanvas.rawText),
      }
    : null;

  const markdown = htmlToGfmMarkdown(extracted.html);
  const saved = writeHarvestArtifacts(specsDir, markdown, extracted.assets, new Date(), canvasArtifact, {
    workspaceRoot,
  });

  return {
    ok: true,
    ...saved,
    imagePaths: saved.assetRelPaths,
    imageCount: saved.handoffAssetNames.length,
    markdownLength: markdown.length,
  };
}
