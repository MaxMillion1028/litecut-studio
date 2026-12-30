import { TRANSITION_CATALOG } from '../engine/compositor.js';
import {
  ADJACENT_EPSILON,
  MIN_CLIP_DURATION,
  applyLinkedTransition,
  moveClip,
  trimClipEdge,
} from '../core/timelineOps.js';
import { analyzeClipLoudness } from '../engine/loudnessAnalyzer.js';

/**
 * 27 Open-Source Commercial-Safe Fonts (100% SIL Open Font License 1.1 — Zero Copyright Risk for YouTube Monetization).
 * Every font stack falls back strictly to SIL OFL Noto Sans TC / Noto Serif TC (never proprietary OS fonts).
 */
export const OPEN_LICENSE_FONT_GROUPS = [
  {
    groupLabel: '台灣繁體中文原生無版權字體 (SIL OFL 1.1 商用免授權)',
    fonts: [
      { label: '思源黑體 Noto Sans TC (現代標準黑體 • OFL)', value: "'Noto Sans TC', sans-serif" },
      { label: '芫荽體 Iansui (台灣硬筆楷書不缺字 • OFL)', value: "'Iansui', 'Noto Sans TC', sans-serif" },
      { label: '朱古力古典黑體 Chocolate Classical Sans (人文印刷黑體 • OFL)', value: "'Chocolate Classical Sans', 'Noto Sans TC', sans-serif" },
      { label: '仙人掌古典明體 Cactus Classical Serif (典雅繁體明體 • OFL)', value: "'Cactus Classical Serif', 'Noto Serif TC', serif" },
      { label: '思源宋體 Noto Serif TC (電影字幕質感宋體 • OFL)', value: "'Noto Serif TC', serif" },
      { label: '霞鶩文楷 LXGW WenKai TC (手寫書法文青楷體 • OFL)', value: "'LXGW WenKai TC', 'Noto Sans TC', serif" },
    ],
  },
  {
    groupLabel: '漢字綜藝／手寫／圓體無版權字體 (SIL OFL 1.1 商用免授權)',
    fonts: [
      { label: '克莉教科書體 Klee One (清新硬筆手寫 • OFL)', value: "'Klee One', 'Iansui', 'Noto Sans TC', sans-serif" },
      { label: '禪圓體 Zen Maru Gothic (親切 Vlog 圓體 • OFL)', value: "'Zen Maru Gothic', 'Noto Sans TC', sans-serif" },
      { label: '日系粗圓體 M PLUS Rounded 1c (綜藝圓潤字 • OFL)', value: "'M PLUS Rounded 1c', 'Noto Sans TC', sans-serif" },
      { label: '超粗綜藝體 Dela Gothic One (醒目大字卡 • OFL)', value: "'Dela Gothic One', 'Noto Sans TC', sans-serif" },
      { label: '立體雙線體 Rampart One (3D 空心陰影綜藝字 • OFL)', value: "'Rampart One', 'Noto Sans TC', sans-serif" },
      { label: '搖滾動感體 RocknRoll One (活潑節奏標題字 • OFL)', value: "'RocknRoll One', 'Noto Sans TC', sans-serif" },
      { label: '熱血漫畫體 Reggae One (銳利動漫衝擊字 • OFL)', value: "'Reggae One', 'Noto Sans TC', sans-serif" },
      { label: '可愛手寫圓體 Hachi Maru Pop (甜美手繪風 • OFL)', value: "'Hachi Maru Pop', 'Noto Sans TC', sans-serif" },
      { label: '手寫麥克筆 Yusei Magic (街頭手繪塗鴉 • OFL)', value: "'Yusei Magic', 'Noto Sans TC', sans-serif" },
      { label: '流麗明朝 Shippori Mincho (紀錄片標題明朝體 • OFL)', value: "'Shippori Mincho', 'Noto Serif TC', serif" },
      { label: '復古像素體 DotGothic16 (8-bit 電玩點陣字 • OFL)', value: "'DotGothic16', 'Noto Sans TC', sans-serif" },
    ],
  },
  {
    groupLabel: '英文／數字無版權標題字體 (SIL OFL 1.1 • 中英混排自動搭思源黑體)',
    fonts: [
      { label: 'Anton (YouTube 縮圖超粗衝擊英數 • OFL)', value: "'Anton', 'Noto Sans TC', sans-serif" },
      { label: 'Bebas Neue (YouTube 經典高窄大標題英數 • OFL)', value: "'Bebas Neue', 'Noto Sans TC', sans-serif" },
      { label: 'Poppins ExtraBold (圓潤現代幾何英數 • OFL)', value: "'Poppins', 'Noto Sans TC', sans-serif" },
      { label: 'Montserrat ExtraBold (時尚寬體幾何標題 • OFL)', value: "'Montserrat', 'Noto Sans TC', sans-serif" },
      { label: 'Inter Bold (俐落科技無襯線英數 • OFL)', value: "'Inter', 'Noto Sans TC', sans-serif" },
      { label: 'Oswald Bold (新聞感緊湊醒目英數 • OFL)', value: "'Oswald', 'Noto Sans TC', sans-serif" },
      { label: 'Cinzel Bold (電影史詩古典襯線英文 • OFL)', value: "'Cinzel', 'Noto Serif TC', serif" },
      { label: 'Playfair Display (精品雜誌優雅襯線英文 • OFL)', value: "'Playfair Display', 'Noto Serif TC', serif" },
      { label: 'Caveat Bold (自然手寫筆記英文 • OFL)', value: "'Caveat', 'Iansui', 'Noto Sans TC', cursive" },
      { label: 'JetBrains Mono (等寬科技時間碼英數 • OFL)', value: "'JetBrains Mono', 'Noto Sans TC', monospace" },
    ],
  },
];

const QUICK_SWATCHES = ['#ffffff', '#ffd859', '#5ce1e6', '#ff7b72', '#7ee787', '#ffa657', '#111318'];

export function mountInspectorView(container, store) {
  container.innerHTML = `
    <div class="panel-header">
      <span class="panel-title">屬性檢查器 INSPECTOR</span>
    </div>
    <div id="inspector-body" class="panel-body"></div>
  `;

  const body = container.querySelector('#inspector-body');
  let activeClipSignature = null;
  let loudnessReqToken = 0;

  function updateSelectedClip(mutator, label = null, live = false) {
    const clipId = store.getState().ui.selectedClipId;
    if (!clipId) return;
    if (live) {
      store.mutateTimelineLive((draft) => {
        const clip = draft.clips.find((c) => c.id === clipId);
        if (clip) mutator(clip);
      });
    } else {
      store.commitTimeline((draft) => {
        const clip = draft.clips.find((c) => c.id === clipId);
        if (clip) mutator(clip);
      }, label);
    }
  }

  function buildTimingAndTrackControlsHtml(clip, tracks, maxAvailDuration) {
    const compatibleTracks = tracks.filter((t) => {
      if (t.locked) return false;
      if (clip.type === 'subtitle') return t.type === 'subtitle';
      if (clip.type === 'audio') return t.type === 'audio';
      return t.type === 'video';
    });

    const maxHint = Number.isFinite(maxAvailDuration)
      ? `（最長可用 ${maxAvailDuration.toFixed(2)}s）`
      : '（可無限拉長）';

    return `
      <div class="inspector-section">
        <div class="inspector-section-title">
          <span>軌道位置與長短自由調整</span>
          <span class="field-value">${clip.duration.toFixed(2)}s</span>
        </div>
        <div style="font-size:11.5px;font-weight:600;color:var(--text-primary);margin-bottom:8px;word-break:break-all;">
          ${clip.name.replace(/</g, '&lt;')}
        </div>

        <div class="field-row">
          <label class="field-label" for="sel-clip-track">所屬相容軌道（亦可直接於時間軸上下拖曳換軌）</label>
          <select id="sel-clip-track" class="select-control">
            ${compatibleTracks
              .map(
                (t) =>
                  `<option value="${t.id}" ${t.id === clip.trackId ? 'selected' : ''}>${t.name}</option>`
              )
              .join('')}
          </select>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <div class="field-row" style="margin-bottom:0;">
            <label class="field-label" for="inp-clip-start">起點秒數</label>
            <input id="inp-clip-start" class="input-control" type="number" min="0" step="0.1" value="${clip.startTime.toFixed(2)}" />
          </div>
          <div class="field-row" style="margin-bottom:0;">
            <label class="field-label" for="inp-clip-dur">片段長度 ${maxHint}</label>
            <input id="inp-clip-dur" class="input-control" type="number" min="0.2" step="0.1" value="${clip.duration.toFixed(2)}" />
          </div>
        </div>

        <div style="display:flex;gap:5px;margin-top:7px;">
          <button id="btn-dur-minus" class="btn btn-sm" style="flex:1;">縮短 -0.5s</button>
          <button id="btn-dur-plus" class="btn btn-sm" style="flex:1;">拉長 +0.5s</button>
        </div>
      </div>
    `;
  }

  function wireTimingAndTrackControls(clip, maxSourceDuration) {
    const selTrack = body.querySelector('#sel-clip-track');
    const inpStart = body.querySelector('#inp-clip-start');
    const inpDur = body.querySelector('#inp-clip-dur');
    const btnMinus = body.querySelector('#btn-dur-minus');
    const btnPlus = body.querySelector('#btn-dur-plus');

    if (selTrack) {
      selTrack.addEventListener('change', (e) => {
        const nextTrackId = e.target.value;
        activeClipSignature = null;
        store.commitTimeline((draft) => {
          const cur = draft.clips.find((c) => c.id === clip.id);
          if (!cur) return;
          draft.clips = moveClip(draft.clips, clip.id, cur.startTime, nextTrackId, draft.tracks);
        }, '已將片段移至相容軌道');
      });
    }

    if (inpStart) {
      inpStart.addEventListener('change', () => {
        const val = Math.max(0, Number(inpStart.value) || 0);
        activeClipSignature = null;
        store.commitTimeline((draft) => {
          const cur = draft.clips.find((c) => c.id === clip.id);
          if (!cur) return;
          draft.clips = moveClip(draft.clips, clip.id, val, cur.trackId, draft.tracks);
        }, '已調整片段時間軸起點');
      });
    }

    const applyNewDuration = (targetDur) => {
      const clampedDur = Math.max(MIN_CLIP_DURATION, targetDur);
      activeClipSignature = null;
      store.commitTimeline((draft) => {
        const cur = draft.clips.find((c) => c.id === clip.id);
        if (!cur) return;
        draft.clips = trimClipEdge(
          draft.clips,
          clip.id,
          'right',
          cur.startTime + clampedDur,
          maxSourceDuration
        );
      }, '已調整片段長短');
    };

    if (inpDur) {
      inpDur.addEventListener('change', () => {
        applyNewDuration(Number(inpDur.value) || clip.duration);
      });
    }
    if (btnMinus) {
      btnMinus.addEventListener('click', () => {
        const cur = store.getState().timeline.clips.find((c) => c.id === clip.id);
        if (cur) applyNewDuration(cur.duration - 0.5);
      });
    }
    if (btnPlus) {
      btnPlus.addEventListener('click', () => {
        const cur = store.getState().timeline.clips.find((c) => c.id === clip.id);
        if (cur) applyNewDuration(cur.duration + 0.5);
      });
    }
  }

  function renderEmptyInspector(state) {
    const res = state.timeline.settings.resolution || '1080p';
    body.innerHTML = `
      <div class="inspector-section">
        <div class="inspector-section-title">專案設定 (YouTube 16:9)</div>
        <div class="field-row">
          <label class="field-label" for="select-project-res">預設輸出畫質</label>
          <select id="select-project-res" class="select-control">
            <option value="1080p" ${res === '1080p' ? 'selected' : ''}>1920 × 1080 (YouTube 1080p Full HD)</option>
            <option value="720p" ${res === '720p' ? 'selected' : ''}>1280 × 720 (YouTube 720p HD 輕快)</option>
          </select>
        </div>
        <div style="font-size:11.5px;color:var(--text-muted);line-height:1.5;">
          點選下方時間軸上的任一<strong>影片、音訊或字幕片段</strong>，即可自由拖曳換軌、拉長拉短、自由裁剪畫面、一鍵套用建議分貝音量，或設定 27 款無版權字體與陰影。
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-section-title">Mac 剪接與備份快捷鍵</div>
        <div class="shortcut-list">
          <div class="shortcut-item"><span>立即備份專案與素材連結</span><kbd>⌘ + S</kbd></div>
          <div class="shortcut-item"><span>播放 / 暫停</span><kbd>Space</kbd></div>
          <div class="shortcut-item"><span>選取修剪 / 剃刀切割</span><div><kbd>A</kbd> <kbd>B</kbd></div></div>
          <div class="shortcut-item"><span>在播放頭位置切開</span><kbd>⌘ + B</kbd></div>
          <div class="shortcut-item"><span>刪除 / 漣漪刪除補齊</span><div><kbd>Delete</kbd> <kbd>⇧+Del</kbd></div></div>
          <div class="shortcut-item"><span>復原 / 重做</span><kbd>⌘ + Z</kbd></div>
        </div>
      </div>
    `;

    body.querySelector('#select-project-res').addEventListener('change', (e) => {
      store.commitTimeline((draft) => {
        draft.settings.resolution = e.target.value;
      }, `專案輸出預設切換為 ${e.target.value}`);
    });
  }

  function renderSubtitleInspector(clip, tracks) {
    const st = clip.subtitleStyle || {};
    const strokeOn = st.strokeEnabled !== false;
    const shadowOn = Boolean(st.shadowEnabled);

    body.innerHTML = `
      ${buildTimingAndTrackControlsHtml(clip, tracks, Infinity)}

      <div class="inspector-section">
        <div class="inspector-section-title">
          <span>字幕內容與無版權商用字體</span>
        </div>
        <div class="field-row">
          <label class="field-label" for="inp-sub-text">字幕文字（可換行，亦可在預覽畫面直接拖曳位置）</label>
          <textarea id="inp-sub-text" class="textarea-control" rows="2">${st.text || ''}</textarea>
        </div>

        <div class="field-row">
          <label class="field-label" for="sel-sub-font">無版權字體選擇 (共 27 款 SIL OFL 認證)</label>
          <select id="sel-sub-font" class="select-control">
            ${OPEN_LICENSE_FONT_GROUPS.map(
              (grp) => `
              <optgroup label="${grp.groupLabel}">
                ${grp.fonts
                  .map(
                    (f) =>
                      `<option value="${f.value.replace(/"/g, '&quot;')}" ${
                        st.fontFamily === f.value ? 'selected' : ''
                      }>${f.label}</option>`
                  )
                  .join('')}
              </optgroup>
            `
            ).join('')}
          </select>
          <div style="font-size:10.5px;color:hsl(152, 58%, 62%);margin-top:3px;">
            ✓ 版權審核通過：全部採用 SIL Open Font License 1.1 開源授權，YouTube 公開與商業營利 100% 免版權問題。
          </div>
        </div>

        <div class="field-row">
          <div class="field-label">
            <span>字體大小 (放大 / 縮小)</span>
            <div style="display:flex;align-items:center;gap:4px;">
              <button id="btn-font-smaller" class="btn btn-sm" style="height:20px;padding:0 6px;">A-</button>
              <span id="val-sub-size" class="field-value">${st.fontSize || 60}px</span>
              <button id="btn-font-larger" class="btn btn-sm" style="height:20px;padding:0 6px;">A+</button>
            </div>
          </div>
          <input id="rng-sub-size" type="range" min="20" max="160" step="1" value="${st.fontSize || 60}" />
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-section-title">文字顏色與外框描邊</div>
        <div class="field-inline">
          <span class="field-label">文字顏色</span>
          <div class="swatch-row">
            ${QUICK_SWATCHES.map(
              (hex) =>
                `<button class="color-swatch" data-swatch="${hex}" style="background:${hex}" title="${hex}"></button>`
            ).join('')}
            <input id="col-sub-text" type="color" value="${st.color || '#ffffff'}" />
          </div>
        </div>

        <div class="field-inline" style="margin-top:10px;">
          <span class="field-label">字體外框邊框 (描邊開關)</span>
          <button id="btn-toggle-stroke" class="btn btn-sm ${strokeOn ? 'btn-active' : ''}">
            ${strokeOn ? '邊框：已開啟' : '邊框：已關閉'}
          </button>
        </div>

        <div id="stroke-controls-group" style="${strokeOn ? '' : 'opacity:0.35;pointer-events:none;'}">
          <div class="field-inline">
            <span class="field-label">邊框顏色</span>
            <input id="col-sub-stroke" type="color" value="${st.strokeColor || '#101216'}" />
          </div>

          <div class="field-row">
            <div class="field-label">
              <span>邊框粗細</span>
              <span id="val-sub-stroke" class="field-value">${st.strokeWidth ?? 7}px</span>
            </div>
            <input id="rng-sub-stroke" type="range" min="1" max="18" step="0.5" value="${st.strokeWidth || 7}" />
          </div>
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-section-title">字幕立體陰影調整 SHADOW</div>
        <div class="field-inline">
          <span class="field-label">文字陰影開關</span>
          <button id="btn-toggle-shadow" class="btn btn-sm ${shadowOn ? 'btn-active' : ''}">
            ${shadowOn ? '陰影：已開啟' : '陰影：已關閉'}
          </button>
        </div>

        <div id="shadow-controls-group" style="${shadowOn ? '' : 'opacity:0.35;pointer-events:none;'}">
          <div class="field-inline">
            <span class="field-label">陰影顏色</span>
            <input id="col-sub-shadow" type="color" value="${st.shadowColor || '#000000'}" />
          </div>

          <div class="field-row">
            <div class="field-label">
              <span>陰影濃淡 (透明度)</span>
              <span id="val-shadow-op" class="field-value">${Math.round((st.shadowOpacity ?? 0.72) * 100)}%</span>
            </div>
            <input id="rng-shadow-op" type="range" min="0.1" max="1" step="0.05" value="${st.shadowOpacity ?? 0.72}" />
          </div>

          <div class="field-row">
            <div class="field-label">
              <span>陰影柔和模糊度 (Blur)</span>
              <span id="val-shadow-blur" class="field-value">${st.shadowBlur ?? 8}px</span>
            </div>
            <input id="rng-shadow-blur" type="range" min="0" max="32" step="1" value="${st.shadowBlur ?? 8}" />
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div class="field-row" style="margin-bottom:0;">
              <div class="field-label">
                <span>水平偏移 X</span>
                <span id="val-shadow-x" class="field-value">${st.shadowOffsetX ?? 3}px</span>
              </div>
              <input id="rng-shadow-x" type="range" min="-24" max="24" step="1" value="${st.shadowOffsetX ?? 3}" />
            </div>
            <div class="field-row" style="margin-bottom:0;">
              <div class="field-label">
                <span>垂直偏移 Y</span>
                <span id="val-shadow-y" class="field-value">${st.shadowOffsetY ?? 4}px</span>
              </div>
              <input id="rng-shadow-y" type="range" min="-24" max="24" step="1" value="${st.shadowOffsetY ?? 4}" />
            </div>
          </div>
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-section-title">快速對齊與淡入淡出</div>
        <div class="preset-grid" style="margin-bottom:10px;">
          <button class="btn btn-sm pos-preset" data-x="0.5" data-y="0.86">底部標準</button>
          <button class="btn btn-sm pos-preset" data-x="0.5" data-y="0.5">畫面正中</button>
          <button class="btn btn-sm pos-preset" data-x="0.5" data-y="0.14">頂部標題</button>
        </div>
        <div class="field-row">
          <div class="field-label">
            <span>字幕淡入 / 淡出秒數</span>
            <span id="val-sub-fade" class="field-value">${(clip.transitionIn?.duration || 0).toFixed(2)}s</span>
          </div>
          <input id="rng-sub-fade" type="range" min="0" max="1.5" step="0.05" value="${clip.transitionIn?.duration || 0}" />
        </div>
      </div>
    `;

    wireTimingAndTrackControls(clip, Infinity);

    const inpText = body.querySelector('#inp-sub-text');
    let textCommittedOnce = false;
    inpText.addEventListener('focus', () => {
      textCommittedOnce = false;
    });
    inpText.addEventListener('input', () => {
      if (!textCommittedOnce) {
        store.recordDragStart();
        textCommittedOnce = true;
      }
      updateSelectedClip(
        (c) => {
          c.subtitleStyle.text = inpText.value;
          c.name = inpText.value.trim().slice(0, 18) || '字幕片段';
        },
        null,
        true
      );
    });

    body.querySelector('#sel-sub-font').addEventListener('change', async (e) => {
      const fontVal = e.target.value;
      updateSelectedClip((c) => {
        c.subtitleStyle.fontFamily = fontVal;
      }, '已切換無版權開源字體');

      if (document.fonts && document.fonts.load) {
        try {
          await document.fonts.load(`700 48px ${fontVal}`, inpText.value || '台灣繁體字測試ABC123');
          store.updateUI({ statusMessage: '無版權字體已載入並更新畫面' });
        } catch {
          // ignore
        }
      }
    });

    const rngSize = body.querySelector('#rng-sub-size');
    const valSize = body.querySelector('#val-sub-size');
    rngSize.addEventListener('pointerdown', () => store.recordDragStart());
    rngSize.addEventListener('input', () => {
      const sz = Number(rngSize.value);
      valSize.textContent = `${sz}px`;
      updateSelectedClip(
        (c) => {
          c.subtitleStyle.fontSize = sz;
        },
        null,
        true
      );
    });

    body.querySelector('#btn-font-smaller').addEventListener('click', () => {
      const next = Math.max(20, (Number(rngSize.value) || 60) - 6);
      rngSize.value = String(next);
      valSize.textContent = `${next}px`;
      updateSelectedClip((c) => {
        c.subtitleStyle.fontSize = next;
      }, '已縮小字幕');
    });
    body.querySelector('#btn-font-larger').addEventListener('click', () => {
      const next = Math.min(160, (Number(rngSize.value) || 60) + 6);
      rngSize.value = String(next);
      valSize.textContent = `${next}px`;
      updateSelectedClip((c) => {
        c.subtitleStyle.fontSize = next;
      }, '已放大字幕');
    });

    const colText = body.querySelector('#col-sub-text');
    colText.addEventListener('input', () => {
      updateSelectedClip((c) => {
        c.subtitleStyle.color = colText.value;
      }, '已變更字幕顏色');
    });

    body.querySelectorAll('.color-swatch').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hex = btn.dataset.swatch;
        colText.value = hex;
        updateSelectedClip((c) => {
          c.subtitleStyle.color = hex;
        }, '已套用字幕色票');
      });
    });

    body.querySelector('#btn-toggle-stroke').addEventListener('click', () => {
      activeClipSignature = null;
      updateSelectedClip((c) => {
        c.subtitleStyle.strokeEnabled = c.subtitleStyle.strokeEnabled === false;
      }, '已切換字幕邊框開關');
    });

    const colStroke = body.querySelector('#col-sub-stroke');
    colStroke.addEventListener('input', () => {
      updateSelectedClip((c) => {
        c.subtitleStyle.strokeColor = colStroke.value;
      }, '已變更字幕邊框顏色');
    });

    const rngStroke = body.querySelector('#rng-sub-stroke');
    const valStroke = body.querySelector('#val-sub-stroke');
    rngStroke.addEventListener('pointerdown', () => store.recordDragStart());
    rngStroke.addEventListener('input', () => {
      const v = Number(rngStroke.value);
      valStroke.textContent = `${v}px`;
      updateSelectedClip(
        (c) => {
          c.subtitleStyle.strokeWidth = v;
        },
        null,
        true
      );
    });

    // Shadow controls
    body.querySelector('#btn-toggle-shadow').addEventListener('click', () => {
      activeClipSignature = null;
      updateSelectedClip((c) => {
        c.subtitleStyle.shadowEnabled = !c.subtitleStyle.shadowEnabled;
      }, '已切換字幕陰影開關');
    });

    const colShadow = body.querySelector('#col-sub-shadow');
    colShadow.addEventListener('input', () => {
      updateSelectedClip((c) => {
        c.subtitleStyle.shadowColor = colShadow.value;
      }, '已變更字幕陰影顏色');
    });

    const bindShadowRange = (rngId, valId, prop, suffix) => {
      const rng = body.querySelector(rngId);
      const valEl = body.querySelector(valId);
      rng.addEventListener('pointerdown', () => store.recordDragStart());
      rng.addEventListener('input', () => {
        const v = Number(rng.value);
        valEl.textContent = suffix === '%' ? `${Math.round(v * 100)}%` : `${v}${suffix}`;
        updateSelectedClip(
          (c) => {
            c.subtitleStyle[prop] = v;
          },
          null,
          true
        );
      });
    };

    bindShadowRange('#rng-shadow-op', '#val-shadow-op', 'shadowOpacity', '%');
    bindShadowRange('#rng-shadow-blur', '#val-shadow-blur', 'shadowBlur', 'px');
    bindShadowRange('#rng-shadow-x', '#val-shadow-x', 'shadowOffsetX', 'px');
    bindShadowRange('#rng-shadow-y', '#val-shadow-y', 'shadowOffsetY', 'px');

    body.querySelectorAll('.pos-preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        const x = Number(btn.dataset.x);
        const y = Number(btn.dataset.y);
        updateSelectedClip((c) => {
          c.subtitleStyle.x = x;
          c.subtitleStyle.y = y;
        }, '已套用字幕對齊位置');
      });
    });

    const rngFade = body.querySelector('#rng-sub-fade');
    const valFade = body.querySelector('#val-sub-fade');
    rngFade.addEventListener('pointerdown', () => store.recordDragStart());
    rngFade.addEventListener('input', () => {
      const v = Number(rngFade.value);
      valFade.textContent = `${v.toFixed(2)}s`;
      updateSelectedClip(
        (c) => {
          c.transitionIn = { type: v > 0 ? 'dissolve' : 'none', duration: v };
          c.transitionOut = { type: v > 0 ? 'dissolve' : 'none', duration: v };
        },
        null,
        true
      );
    });
  }

  function renderMediaClipInspector(clip, state) {
    const allClips = state.timeline.clips;
    const tracks = state.timeline.tracks;
    const media = state.mediaPool.find((m) => m.id === clip.mediaId);
    const maxSourceDur =
      (clip.type === 'video' || clip.type === 'audio') && Number.isFinite(media?.duration)
        ? media.duration
        : Infinity;
    const maxAvailDur = Number.isFinite(maxSourceDur)
      ? Math.max(MIN_CLIP_DURATION, maxSourceDur - (clip.sourceOffset || 0))
      : Infinity;

    const isVisual = clip.type === 'video' || clip.type === 'image';
    const isAudio = clip.type === 'audio';
    const tIn = clip.transitionIn || { type: 'none', duration: 0.6 };
    const tOut = clip.transitionOut || { type: 'none', duration: 0.6 };
    const crop = clip.crop || { top: 0, bottom: 0, left: 0, right: 0 };

    let prevNeighbor = null;
    let nextNeighbor = null;
    if (isVisual) {
      const sameTrack = allClips
        .filter((c) => c.trackId === clip.trackId && (c.type === 'video' || c.type === 'image'))
        .sort((a, b) => a.startTime - b.startTime);
      const idx = sameTrack.findIndex((c) => c.id === clip.id);
      if (idx > 0) {
        const cand = sameTrack[idx - 1];
        if (Math.abs(cand.startTime + cand.duration - clip.startTime) <= ADJACENT_EPSILON) {
          prevNeighbor = cand;
        }
      }
      if (idx !== -1 && idx + 1 < sameTrack.length) {
        const cand = sameTrack[idx + 1];
        if (Math.abs(clip.startTime + clip.duration - cand.startTime) <= ADJACENT_EPSILON) {
          nextNeighbor = cand;
        }
      }
    }

    body.innerHTML = `
      ${buildTimingAndTrackControlsHtml(clip, tracks, maxAvailDur)}

      ${
        clip.type === 'video'
          ? `<div style="margin:-4px 0 10px;font-size:11px;color:var(--accent-amber);">• 此影片的音軌已自動分離至下方音訊軌，點選音訊軌片段可使用 AI 分貝檢測一鍵調整建議音量。</div>`
          : ''
      }

      ${
        isVisual
          ? `
      <div class="inspector-section">
        <div class="inspector-section-title">
          <span>畫面自由裁剪與比例 CROP</span>
          <button id="btn-reset-crop" class="btn btn-sm btn-subtle" style="height:20px;padding:0 6px;">重設裁剪</button>
        </div>
        <div class="field-row">
          <label class="field-label" for="sel-fit-mode">16:9 畫面適應方式</label>
          <select id="sel-fit-mode" class="select-control">
            <option value="contain" ${clip.fitMode !== 'cover' ? 'selected' : ''}>完整顯示 (保留比例補黑邊)</option>
            <option value="cover" ${clip.fitMode === 'cover' ? 'selected' : ''}>滿版填滿 16:9 (自動裁切邊緣)</option>
          </select>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:6px;">
          <div class="field-row" style="margin-bottom:2px;">
            <div class="field-label"><span>裁剪上方</span><span id="val-crop-top" class="field-value">${crop.top || 0}%</span></div>
            <input id="rng-crop-top" type="range" min="0" max="45" step="1" value="${crop.top || 0}" />
          </div>
          <div class="field-row" style="margin-bottom:2px;">
            <div class="field-label"><span>裁剪下方</span><span id="val-crop-bottom" class="field-value">${crop.bottom || 0}%</span></div>
            <input id="rng-crop-bottom" type="range" min="0" max="45" step="1" value="${crop.bottom || 0}" />
          </div>
          <div class="field-row" style="margin-bottom:0;">
            <div class="field-label"><span>裁剪左側</span><span id="val-crop-left" class="field-value">${crop.left || 0}%</span></div>
            <input id="rng-crop-left" type="range" min="0" max="45" step="1" value="${crop.left || 0}" />
          </div>
          <div class="field-row" style="margin-bottom:0;">
            <div class="field-label"><span>裁剪右側</span><span id="val-crop-right" class="field-value">${crop.right || 0}%</span></div>
            <input id="rng-crop-right" type="range" min="0" max="45" step="1" value="${crop.right || 0}" />
          </div>
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-section-title">流暢雙向呼應轉場 TRANSITIONS</div>
        <div class="field-row">
          <label class="field-label" for="sel-trans-in">
            <span>片頭轉場 (Transition In)</span>
            ${
              prevNeighbor
                ? `<span style="font-size:10px;color:var(--accent-amber);">⇄ 自動呼應前段片尾</span>`
                : ''
            }
          </label>
          <select id="sel-trans-in" class="select-control">
            ${TRANSITION_CATALOG.map(
              (o) => `<option value="${o.value}" ${tIn.type === o.value ? 'selected' : ''}>${o.label}</option>`
            ).join('')}
          </select>
        </div>

        <div class="field-row">
          <div class="field-label">
            <span>片頭轉場秒數</span>
            <span id="val-trans-in-dur" class="field-value">${(tIn.duration || 0.6).toFixed(2)}s</span>
          </div>
          <input id="rng-trans-in-dur" type="range" min="0.2" max="2.5" step="0.1" value="${tIn.duration || 0.6}" />
        </div>

        <div class="field-row" style="margin-top:10px;">
          <label class="field-label" for="sel-trans-out">
            <span>片尾轉場 (Transition Out)</span>
            ${
              nextNeighbor
                ? `<span style="font-size:10px;color:var(--accent-amber);">⇄ 自動呼應後段片頭</span>`
                : ''
            }
          </label>
          <select id="sel-trans-out" class="select-control">
            ${TRANSITION_CATALOG.map(
              (o) => `<option value="${o.value}" ${tOut.type === o.value ? 'selected' : ''}>${o.label}</option>`
            ).join('')}
          </select>
        </div>

        <div class="field-row">
          <div class="field-label">
            <span>片尾轉場秒數</span>
            <span id="val-trans-out-dur" class="field-value">${(tOut.duration || 0.6).toFixed(2)}s</span>
          </div>
          <input id="rng-trans-out-dur" type="range" min="0.2" max="2.5" step="0.1" value="${tOut.duration || 0.6}" />
        </div>
      </div>
      `
          : ''
      }

      ${
        isAudio
          ? `
      <div class="inspector-section">
        <div class="inspector-section-title">音訊處理與 YouTube 分貝建議音量</div>

        <div id="loudness-recommendation-box" class="spec-box" style="margin:0 0 12px;padding:10px;">
          <div id="loudness-meter-text" style="font-size:11px;color:var(--text-secondary);margin-bottom:7px;">
            正在檢測此片段實際分貝數 (dBFS)...
          </div>
          <button id="btn-apply-recommended-vol" class="btn btn-active" style="width:100%;height:30px;font-weight:600;margin-bottom:6px;" disabled>
            正在計算建議音量...
          </button>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:4px;">
            <button id="btn-rec-dialogue" class="btn btn-sm" style="font-size:10.5px;padding:0 4px;" disabled title="YouTube 人聲對白推薦 -12 ~ -6 dB (目標 -9 dB)">人聲 -9dB</button>
            <button id="btn-rec-bgm" class="btn btn-sm" style="font-size:10.5px;padding:0 4px;" disabled title="有人聲時背景音樂推薦 -28 ~ -20 dB (目標 -23 dB)">配樂 -23dB</button>
            <button id="btn-rec-sfx" class="btn btn-sm" style="font-size:10.5px;padding:0 4px;" disabled title="音效或純音樂推薦 -18 ~ -12 dB (目標 -14 dB)">音效 -14dB</button>
          </div>
        </div>

        <div class="field-inline">
          <span class="field-label">片段靜音</span>
          <button id="btn-clip-mute" class="btn btn-sm ${clip.muted ? 'btn-active' : ''}">
            ${clip.muted ? '已靜音 (點此開啟)' : '正常發聲'}
          </button>
        </div>

        <div class="field-row">
          <div class="field-label">
            <span>音量大小 (0% – 200%)</span>
            <span id="val-clip-vol" class="field-value">${Math.round((clip.volume ?? 1) * 100)}%</span>
          </div>
          <input id="rng-clip-vol" type="range" min="0" max="2" step="0.01" value="${clip.volume ?? 1}" />
        </div>

        <div class="field-row">
          <div class="field-label">
            <span>聲音淡入 (Audio Fade In)</span>
            <span id="val-audio-in" class="field-value">${(clip.fadeIn || 0).toFixed(1)}s</span>
          </div>
          <input id="rng-audio-in" type="range" min="0" max="4" step="0.1" value="${clip.fadeIn || 0}" />
        </div>

        <div class="field-row">
          <div class="field-label">
            <span>聲音淡出 (Audio Fade Out)</span>
            <span id="val-audio-out" class="field-value">${(clip.fadeOut || 0).toFixed(1)}s</span>
          </div>
          <input id="rng-audio-out" type="range" min="0" max="4" step="0.1" value="${clip.fadeOut || 0}" />
        </div>
      </div>
      `
          : ''
      }
    `;

    wireTimingAndTrackControls(clip, maxSourceDur);

    if (isVisual) {
      body.querySelector('#sel-fit-mode').addEventListener('change', (e) => {
        updateSelectedClip((c) => {
          c.fitMode = e.target.value;
        }, '已更新畫面比例模式');
      });

      const bindCropSide = (rngId, valId, side) => {
        const rng = body.querySelector(rngId);
        const val = body.querySelector(valId);
        rng.addEventListener('pointerdown', () => store.recordDragStart());
        rng.addEventListener('input', () => {
          const pct = Number(rng.value);
          val.textContent = `${pct}%`;
          updateSelectedClip(
            (c) => {
              c.crop = { ...(c.crop || { top: 0, bottom: 0, left: 0, right: 0 }), [side]: pct };
            },
            null,
            true
          );
        });
      };

      bindCropSide('#rng-crop-top', '#val-crop-top', 'top');
      bindCropSide('#rng-crop-bottom', '#val-crop-bottom', 'bottom');
      bindCropSide('#rng-crop-left', '#val-crop-left', 'left');
      bindCropSide('#rng-crop-right', '#val-crop-right', 'right');

      body.querySelector('#btn-reset-crop').addEventListener('click', () => {
        activeClipSignature = null;
        updateSelectedClip((c) => {
          c.crop = { top: 0, bottom: 0, left: 0, right: 0 };
        }, '已重設畫面裁剪範圍');
      });

      body.querySelector('#sel-trans-in').addEventListener('change', (e) => {
        const val = e.target.value;
        store.commitTimeline(
          (draft) => {
            draft.clips = applyLinkedTransition(draft.clips, clip.id, 'in', { type: val });
          },
          prevNeighbor ? '已套用片頭轉場（並自動呼應前一片段片尾轉場）' : '已套用片頭轉場'
        );
      });

      const rngIn = body.querySelector('#rng-trans-in-dur');
      const valIn = body.querySelector('#val-trans-in-dur');
      rngIn.addEventListener('pointerdown', () => store.recordDragStart());
      rngIn.addEventListener('input', () => {
        const v = Number(rngIn.value);
        valIn.textContent = `${v.toFixed(2)}s`;
        store.mutateTimelineLive((draft) => {
          draft.clips = applyLinkedTransition(draft.clips, clip.id, 'in', { duration: v });
        });
      });

      body.querySelector('#sel-trans-out').addEventListener('change', (e) => {
        const val = e.target.value;
        store.commitTimeline(
          (draft) => {
            draft.clips = applyLinkedTransition(draft.clips, clip.id, 'out', { type: val });
          },
          nextNeighbor ? '已套用片尾轉場（並自動呼應後一片段片頭轉場）' : '已套用片尾轉場'
        );
      });

      const rngOut = body.querySelector('#rng-trans-out-dur');
      const valOut = body.querySelector('#val-trans-out-dur');
      rngOut.addEventListener('pointerdown', () => store.recordDragStart());
      rngOut.addEventListener('input', () => {
        const v = Number(rngOut.value);
        valOut.textContent = `${v.toFixed(2)}s`;
        store.mutateTimelineLive((draft) => {
          draft.clips = applyLinkedTransition(draft.clips, clip.id, 'out', { duration: v });
        });
      });
    }

    if (isAudio) {
      const rngVol = body.querySelector('#rng-clip-vol');
      const valVol = body.querySelector('#val-clip-vol');
      const meterText = body.querySelector('#loudness-meter-text');
      const btnApplyRec = body.querySelector('#btn-apply-recommended-vol');
      const btnRecDialogue = body.querySelector('#btn-rec-dialogue');
      const btnRecBgm = body.querySelector('#btn-rec-bgm');
      const btnRecSfx = body.querySelector('#btn-rec-sfx');

      let analyzedRawRmsDb = null;

      const updateVolumeReadout = (volLinear) => {
        const pct = Math.round(volLinear * 100);
        if (analyzedRawRmsDb !== null && analyzedRawRmsDb > -75 && volLinear > 0.001) {
          const effDb = (analyzedRawRmsDb + 20 * Math.log10(volLinear)).toFixed(1);
          valVol.textContent = `${pct}% (${effDb} dB)`;
        } else {
          valVol.textContent = `${pct}%`;
        }
      };

      const applyPresetVolume = (newVol, reasonLabel) => {
        rngVol.value = String(newVol);
        updateVolumeReadout(newVol);
        updateSelectedClip((c) => {
          c.muted = false;
          c.volume = newVol;
        }, reasonLabel);
      };

      // Run async dBFS loudness measurement for this clip segment!
      const myToken = ++loudnessReqToken;
      const trackObj = tracks.find((t) => t.id === clip.trackId);
      analyzeClipLoudness(media, clip, trackObj?.name || '').then((analysis) => {
        if (myToken !== loudnessReqToken || !body.contains(btnApplyRec)) return;
        if (!analysis || analysis.primary.isSilent) {
          meterText.textContent = '此片段接近靜音或無音訊訊號，建議維持 100%。';
          btnApplyRec.textContent = '片段無明顯音訊訊號';
          return;
        }

        analyzedRawRmsDb = analysis.rawRmsDb;
        const curVol = store.getState().timeline.clips.find((c) => c.id === clip.id)?.volume ?? 1;
        updateVolumeReadout(curVol);

        const p = analysis.primary;
        meterText.innerHTML = `實測原始均值：<strong>${analysis.rawRmsDb} dB</strong>（峰值 ${analysis.rawPeakDb} dB）<br/>網路剪輯${p.profile.label}推薦區間：<strong>${p.profile.rangeText}</strong>`;

        btnApplyRec.disabled = false;
        btnApplyRec.textContent = `⚡ 一鍵套用建議音量：${p.recommendedPercent}%（達 ${p.projectedRmsDb} dB）`;
        btnApplyRec.onclick = () =>
          applyPresetVolume(
            p.recommendedVolume,
            `已依 ${p.profile.label} (${p.profile.rangeText}) 標準自動調整音量至 ${p.recommendedPercent}%`
          );

        const dRec = analysis.allRecommendations.dialogue;
        const bRec = analysis.allRecommendations.bgm;
        const sRec = analysis.allRecommendations.sfx;

        btnRecDialogue.disabled = false;
        btnRecDialogue.textContent = `人聲 ${dRec.recommendedPercent}%`;
        btnRecDialogue.onclick = () =>
          applyPresetVolume(
            dRec.recommendedVolume,
            `已套用人聲對白建議分貝 (-9 dB) → 音量 ${dRec.recommendedPercent}%`
          );

        btnRecBgm.disabled = false;
        btnRecBgm.textContent = `配樂 ${bRec.recommendedPercent}%`;
        btnRecBgm.onclick = () =>
          applyPresetVolume(
            bRec.recommendedVolume,
            `已套用墊底背景音樂建議分貝 (-23 dB) → 音量 ${bRec.recommendedPercent}%`
          );

        btnRecSfx.disabled = false;
        btnRecSfx.textContent = `音效 ${sRec.recommendedPercent}%`;
        btnRecSfx.onclick = () =>
          applyPresetVolume(
            sRec.recommendedVolume,
            `已套用音效/純音樂建議分貝 (-14 dB) → 音量 ${sRec.recommendedPercent}%`
          );
      });

      body.querySelector('#btn-clip-mute').addEventListener('click', () => {
        activeClipSignature = null;
        updateSelectedClip((c) => {
          c.muted = !c.muted;
        }, '已切換音訊靜音狀態');
      });

      rngVol.addEventListener('pointerdown', () => store.recordDragStart());
      rngVol.addEventListener('input', () => {
        const v = Number(rngVol.value);
        updateVolumeReadout(v);
        updateSelectedClip(
          (c) => {
            c.volume = v;
          },
          null,
          true
        );
      });

      const rngFadeIn = body.querySelector('#rng-audio-in');
      const valFadeIn = body.querySelector('#val-audio-in');
      rngFadeIn.addEventListener('pointerdown', () => store.recordDragStart());
      rngFadeIn.addEventListener('input', () => {
        const v = Number(rngFadeIn.value);
        valFadeIn.textContent = `${v.toFixed(1)}s`;
        updateSelectedClip(
          (c) => {
            c.fadeIn = v;
          },
          null,
          true
        );
      });

      const rngFadeOut = body.querySelector('#rng-audio-out');
      const valFadeOut = body.querySelector('#val-audio-out');
      rngFadeOut.addEventListener('pointerdown', () => store.recordDragStart());
      rngFadeOut.addEventListener('input', () => {
        const v = Number(rngFadeOut.value);
        valFadeOut.textContent = `${v.toFixed(1)}s`;
        updateSelectedClip(
          (c) => {
            c.fadeOut = v;
          },
          null,
          true
        );
      });
    }
  }

  function render(state, reason) {
    const selectedId = state.ui.selectedClipId;
    const clip = selectedId ? state.timeline.clips.find((c) => c.id === selectedId) : null;
    const strokeFlag = clip?.subtitleStyle?.strokeEnabled !== false;
    const shadowFlag = Boolean(clip?.subtitleStyle?.shadowEnabled);
    const nextSignature = clip
      ? `${clip.id}:${clip.trackId}:${clip.type}:${clip.muted}:${strokeFlag}:${shadowFlag}:${clip.transitionIn?.type}:${clip.transitionOut?.type}:${state.timeline.tracks.length}`
      : `empty:${state.timeline.settings.resolution}`;

    if (reason === 'timeline-live' && nextSignature === activeClipSignature) {
      // Keep start/duration numeric readouts updated smoothly while dragging on timeline!
      if (clip) {
        const inpStart = body.querySelector('#inp-clip-start');
        const inpDur = body.querySelector('#inp-clip-dur');
        if (inpStart && document.activeElement !== inpStart) {
          inpStart.value = clip.startTime.toFixed(2);
        }
        if (inpDur && document.activeElement !== inpDur) {
          inpDur.value = clip.duration.toFixed(2);
        }
      }
      return;
    }
    if (nextSignature === activeClipSignature && reason === 'playhead') {
      return;
    }

    activeClipSignature = nextSignature;

    if (!clip) {
      renderEmptyInspector(state);
    } else if (clip.type === 'subtitle') {
      renderSubtitleInspector(clip, state.timeline.tracks);
    } else {
      renderMediaClipInspector(clip, state);
    }
  }

  store.subscribe(render);
  render(store.getState(), 'init');
}
