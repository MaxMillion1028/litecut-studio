import { TRANSITION_CATALOG } from '../engine/compositor.js';
import { ADJACENT_EPSILON, applyLinkedTransition } from '../core/timelineOps.js';

export const OPEN_LICENSE_FONT_GROUPS = [
  {
    groupLabel: '繁體中文／漢字版權許可開源字體 (SIL OFL 可商用)',
    fonts: [
      { label: '思源黑體 Noto Sans TC (標準現代黑體)', value: "'Noto Sans TC', sans-serif" },
      { label: '思源宋體 Noto Serif TC (電影質感明體)', value: "'Noto Serif TC', serif" },
      { label: '霞鶩文楷 LXGW WenKai TC (手寫書法楷體)', value: "'LXGW WenKai TC', 'Noto Sans TC', serif" },
      { label: '禪圓體 Zen Maru Gothic (親切 Vlog 圓體)', value: "'Zen Maru Gothic', 'Noto Sans TC', sans-serif" },
      { label: '日系粗圓 M PLUS Rounded 1c (綜藝圓潤字)', value: "'M PLUS Rounded 1c', 'Noto Sans TC', sans-serif" },
      { label: '流麗明朝 Shippori Mincho (紀錄片標題明體)', value: "'Shippori Mincho', 'Noto Serif TC', serif" },
      { label: '超粗綜藝體 Dela Gothic One (醒目大字卡)', value: "'Dela Gothic One', 'Noto Sans TC', sans-serif" },
      { label: '手寫麥克筆 Yusei Magic (活潑手繪風)', value: "'Yusei Magic', 'Noto Sans TC', sans-serif" },
      { label: '復古像素體 DotGothic16 (電玩點陣風)', value: "'DotGothic16', 'Noto Sans TC', sans-serif" },
    ],
  },
  {
    groupLabel: '英文／數字開源商用字體 (中英混排自動搭配思源黑體)',
    fonts: [
      { label: 'Inter Bold (現代科技無襯線英數)', value: "'Inter', 'Noto Sans TC', sans-serif" },
      { label: 'Montserrat ExtraBold (幾何時尚寬體標題)', value: "'Montserrat', 'Noto Sans TC', sans-serif" },
      { label: 'Bebas Neue (YouTube 經典高窄衝擊英數)', value: "'Bebas Neue', 'Noto Sans TC', sans-serif" },
      { label: 'Oswald Bold (新聞感緊湊醒目英數)', value: "'Oswald', 'Noto Sans TC', sans-serif" },
      { label: 'Playfair Display (精品雜誌優雅襯線英文)', value: "'Playfair Display', 'Noto Serif TC', serif" },
      { label: 'Caveat Bold (自然手寫筆記英文)', value: "'Caveat', 'LXGW WenKai TC', cursive" },
      { label: 'JetBrains Mono (等寬科技時間碼體)', value: "'JetBrains Mono', 'Noto Sans TC', monospace" },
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
          點選下方時間軸上的任一<strong>影片、音訊或字幕片段</strong>，即可調整雙向呼應轉場、開源字體、描邊開關或音量淡出。
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-section-title">Mac 剪接與備份快捷鍵</div>
        <div class="shortcut-list">
          <div class="shortcut-item"><span>立即備份專案至本機</span><kbd>⌘ + S</kbd></div>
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

  function renderSubtitleInspector(clip) {
    const st = clip.subtitleStyle || {};
    const strokeOn = st.strokeEnabled !== false;

    body.innerHTML = `
      <div class="inspector-section">
        <div class="inspector-section-title">
          <span>字幕內容與開源版權字體</span>
          <span class="field-value">${clip.duration.toFixed(2)}s</span>
        </div>
        <div class="field-row">
          <label class="field-label" for="inp-sub-text">字幕文字（可換行，亦可在畫面直接拖曳位置）</label>
          <textarea id="inp-sub-text" class="textarea-control" rows="2">${st.text || ''}</textarea>
        </div>

        <div class="field-row">
          <label class="field-label" for="sel-sub-font">版權許可中英文字體 (16 款可商用)</label>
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
        <div class="inspector-section-title">文字顏色與邊框描邊</div>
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

        <div id="stroke-controls-group" style="${strokeOn ? '' : 'opacity:0.38;pointer-events:none;'}">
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
        <div class="inspector-section-title">快速位置與淡入淡出</div>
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
      }, '已切換開源版權字體');

      // Ensure webfont glyph subset finishes loading and immediately triggers canvas redraw
      if (document.fonts && document.fonts.load) {
        try {
          await document.fonts.load(`700 48px ${fontVal}`, inpText.value || '測試ABC123');
          store.updateUI({ statusMessage: '字體載入完成並已更新預覽' });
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
      }, '已切換字幕外框描邊開關');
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

  function renderMediaClipInspector(clip, allClips) {
    const isVisual = clip.type === 'video' || clip.type === 'image';
    const isAudio = clip.type === 'audio';
    const tIn = clip.transitionIn || { type: 'none', duration: 0.6 };
    const tOut = clip.transitionOut || { type: 'none', duration: 0.6 };

    // Detect adjacent neighbors on the same video track to display live sync confirmation!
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
      <div class="inspector-section">
        <div class="inspector-section-title">
          <span>片段資訊</span>
          <span class="field-value">${clip.duration.toFixed(2)}s</span>
        </div>
        <div style="font-size:12px;font-weight:600;color:var(--text-primary);margin-bottom:4px;word-break:break-all;">
          ${clip.name.replace(/</g, '&lt;')}
        </div>
        <div style="font-size:11px;color:var(--text-muted);">
          時間軸起點：${clip.startTime.toFixed(2)}s ${
            clip.type !== 'image' ? `• 素材入點：${(clip.sourceOffset || 0).toFixed(2)}s` : ''
          }
        </div>
        ${
          clip.type === 'video'
            ? `<div style="margin-top:6px;font-size:11px;color:var(--accent-amber);">• 此影片的聲音已自動分離至下方音訊軌，點選音訊軌片段即可獨立調整音量與淡入淡出。</div>`
            : ''
        }
      </div>

      ${
        isVisual
          ? `
      <div class="inspector-section">
        <div class="inspector-section-title">畫面比例與多樣化雙向轉場</div>
        <div class="field-row">
          <label class="field-label" for="sel-fit-mode">16:9 畫面適應方式</label>
          <select id="sel-fit-mode" class="select-control">
            <option value="contain" ${clip.fitMode !== 'cover' ? 'selected' : ''}>完整顯示 (保留比例補黑邊)</option>
            <option value="cover" ${clip.fitMode === 'cover' ? 'selected' : ''}>滿版填滿 16:9 (自動裁切邊緣)</option>
          </select>
        </div>

        <div class="field-row" style="margin-top:10px;">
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
        <div class="inspector-section-title">音訊處理 AUDIO</div>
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
          <input id="rng-clip-vol" type="range" min="0" max="2" step="0.05" value="${clip.volume ?? 1}" />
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

    if (isVisual) {
      body.querySelector('#sel-fit-mode').addEventListener('change', (e) => {
        updateSelectedClip((c) => {
          c.fitMode = e.target.value;
        }, '已更新畫面比例模式');
      });

      body.querySelector('#sel-trans-in').addEventListener('change', (e) => {
        const val = e.target.value;
        store.commitTimeline(
          (draft) => {
            draft.clips = applyLinkedTransition(draft.clips, clip.id, 'in', { type: val });
          },
          prevNeighbor
            ? '已套用片頭轉場（並自動呼應前一片段片尾轉場）'
            : '已套用片頭轉場'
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
          nextNeighbor
            ? '已套用片尾轉場（並自動呼應後一片段片頭轉場）'
            : '已套用片尾轉場'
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
      body.querySelector('#btn-clip-mute').addEventListener('click', () => {
        activeClipSignature = null;
        updateSelectedClip((c) => {
          c.muted = !c.muted;
        }, '已切換音訊靜音狀態');
      });

      const rngVol = body.querySelector('#rng-clip-vol');
      const valVol = body.querySelector('#val-clip-vol');
      rngVol.addEventListener('pointerdown', () => store.recordDragStart());
      rngVol.addEventListener('input', () => {
        const v = Number(rngVol.value);
        valVol.textContent = `${Math.round(v * 100)}%`;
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
    const nextSignature = clip
      ? `${clip.id}:${clip.type}:${clip.muted}:${strokeFlag}:${clip.transitionIn?.type}:${clip.transitionOut?.type}`
      : `empty:${state.timeline.settings.resolution}`;

    if (reason === 'timeline-live' && nextSignature === activeClipSignature) {
      return;
    }
    if (nextSignature === activeClipSignature && reason === 'playhead') {
      return;
    }

    activeClipSignature = nextSignature;

    if (!clip) {
      renderEmptyInspector(state);
    } else if (clip.type === 'subtitle') {
      renderSubtitleInspector(clip);
    } else {
      renderMediaClipInspector(clip, state.timeline.clips);
    }
  }

  store.subscribe(render);
  render(store.getState(), 'init');
}
