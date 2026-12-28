const FONT_OPTIONS = [
  { label: '思源黑體 (Noto Sans TC)', value: "'Noto Sans TC', 'PingFang TC', sans-serif" },
  { label: '蘋方黑體 (PingFang / 系統黑體)', value: "'PingFang TC', 'Heiti TC', sans-serif" },
  { label: '優雅明體 (Noto Serif TC)', value: "'Noto Serif TC', 'Songti TC', serif" },
  { label: '現代英數 (Inter Bold)', value: "'Inter', 'Noto Sans TC', sans-serif" },
  { label: '等寬科技字 (JetBrains Mono)', value: "'JetBrains Mono', 'Noto Sans TC', monospace" },
];

const QUICK_SWATCHES = ['#ffffff', '#ffd859', '#5ce1e6', '#ff7b72', '#7ee787', '#111318'];

const TRANSITION_OPTIONS = [
  { value: 'none', label: '無轉場 (硬切)' },
  { value: 'fade', label: '黑場淡入 / 淡出 (Fade Black)' },
  { value: 'dissolve', label: '交叉溶解疊化 (Cross Dissolve)' },
  { value: 'dipWhite', label: '白場閃白淡化 (Dip to White)' },
];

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
          點選下方時間軸上的任一<strong>影片、音訊或字幕片段</strong>，即可在此調整音量、淡入淡出、轉場或字幕字體與顏色。
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-section-title">Mac 必備剪接快捷鍵 (比照 DaVinci)</div>
        <div class="shortcut-list">
          <div class="shortcut-item"><span>播放 / 暫停</span><kbd>Space</kbd></div>
          <div class="shortcut-item"><span>選取與修剪模式</span><kbd>A</kbd></div>
          <div class="shortcut-item"><span>剃刀切割工具</span><kbd>B</kbd></div>
          <div class="shortcut-item"><span>在播放頭位置切開</span><kbd>⌘ + B</kbd></div>
          <div class="shortcut-item"><span>一般刪除片段</span><kbd>Delete</kbd></div>
          <div class="shortcut-item"><span>漣漪刪除 (自動補齊空隙)</span><kbd>⇧ + Delete</kbd></div>
          <div class="shortcut-item"><span>逐幀微調</span><kbd>←</kbd> <kbd>→</kbd></div>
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
    body.innerHTML = `
      <div class="inspector-section">
        <div class="inspector-section-title">
          <span>字幕內容與字體</span>
          <span class="field-value">${clip.duration.toFixed(2)}s</span>
        </div>
        <div class="field-row">
          <label class="field-label" for="inp-sub-text">字幕文字（可換行，亦可在畫面直接拖曳位置）</label>
          <textarea id="inp-sub-text" class="textarea-control" rows="2">${st.text || ''}</textarea>
        </div>

        <div class="field-row">
          <label class="field-label" for="sel-sub-font">字體樣式</label>
          <select id="sel-sub-font" class="select-control">
            ${FONT_OPTIONS.map(
              (f) =>
                `<option value="${f.value.replace(/"/g, '&quot;')}" ${
                  st.fontFamily === f.value ? 'selected' : ''
                }>${f.label}</option>`
            ).join('')}
          </select>
        </div>

        <div class="field-row">
          <div class="field-label">
            <span>字體大小 (放大 / 縮小)</span>
            <div style="display:flex;align-items:center;gap:4px;">
              <button id="btn-font-smaller" class="btn btn-sm" style="height:20px;padding:0 6px;">A-</button>
              <span id="val-sub-size" class="field-value">${st.fontSize || 58}px</span>
              <button id="btn-font-larger" class="btn btn-sm" style="height:20px;padding:0 6px;">A+</button>
            </div>
          </div>
          <input id="rng-sub-size" type="range" min="22" max="150" step="1" value="${st.fontSize || 58}" />
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-section-title">顏色、描邊與底框</div>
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

        <div class="field-inline">
          <span class="field-label">外框描邊顏色</span>
          <input id="col-sub-stroke" type="color" value="${st.strokeColor || '#101216'}" />
        </div>

        <div class="field-row">
          <div class="field-label">
            <span>描邊粗細</span>
            <span id="val-sub-stroke" class="field-value">${st.strokeWidth ?? 7}px</span>
          </div>
          <input id="rng-sub-stroke" type="range" min="0" max="16" step="0.5" value="${st.strokeWidth ?? 7}" />
        </div>

        <div class="field-row">
          <div class="field-label">
            <span>半透明黑底框濃度</span>
            <span id="val-sub-bg" class="field-value">${Math.round((st.bgOpacity ?? 0.48) * 100)}%</span>
          </div>
          <input id="rng-sub-bg" type="range" min="0" max="1" step="0.05" value="${st.bgOpacity ?? 0.48}" />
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
      updateSelectedClip((c) => {
        c.subtitleStyle.text = inpText.value;
        c.name = inpText.value.trim().slice(0, 18) || '字幕片段';
      }, null, true);
    });

    body.querySelector('#sel-sub-font').addEventListener('change', (e) => {
      updateSelectedClip((c) => {
        c.subtitleStyle.fontFamily = e.target.value;
      }, '已變更字幕字體');
    });

    const rngSize = body.querySelector('#rng-sub-size');
    const valSize = body.querySelector('#val-sub-size');
    rngSize.addEventListener('pointerdown', () => store.recordDragStart());
    rngSize.addEventListener('input', () => {
      const sz = Number(rngSize.value);
      valSize.textContent = `${sz}px`;
      updateSelectedClip((c) => {
        c.subtitleStyle.fontSize = sz;
      }, null, true);
    });

    body.querySelector('#btn-font-smaller').addEventListener('click', () => {
      const next = Math.max(20, (Number(rngSize.value) || 58) - 6);
      rngSize.value = String(next);
      valSize.textContent = `${next}px`;
      updateSelectedClip((c) => {
        c.subtitleStyle.fontSize = next;
      }, '已縮小字幕');
    });
    body.querySelector('#btn-font-larger').addEventListener('click', () => {
      const next = Math.min(150, (Number(rngSize.value) || 58) + 6);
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

    const colStroke = body.querySelector('#col-sub-stroke');
    colStroke.addEventListener('input', () => {
      updateSelectedClip((c) => {
        c.subtitleStyle.strokeColor = colStroke.value;
      }, '已變更字幕描邊色');
    });

    const rngStroke = body.querySelector('#rng-sub-stroke');
    const valStroke = body.querySelector('#val-sub-stroke');
    rngStroke.addEventListener('pointerdown', () => store.recordDragStart());
    rngStroke.addEventListener('input', () => {
      const v = Number(rngStroke.value);
      valStroke.textContent = `${v}px`;
      updateSelectedClip((c) => {
        c.subtitleStyle.strokeWidth = v;
      }, null, true);
    });

    const rngBg = body.querySelector('#rng-sub-bg');
    const valBg = body.querySelector('#val-sub-bg');
    rngBg.addEventListener('pointerdown', () => store.recordDragStart());
    rngBg.addEventListener('input', () => {
      const v = Number(rngBg.value);
      valBg.textContent = `${Math.round(v * 100)}%`;
      updateSelectedClip((c) => {
        c.subtitleStyle.bgOpacity = v;
      }, null, true);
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
      updateSelectedClip((c) => {
        c.transitionIn = { type: v > 0 ? 'dissolve' : 'none', duration: v };
        c.transitionOut = { type: v > 0 ? 'dissolve' : 'none', duration: v };
      }, null, true);
    });
  }

  function renderMediaClipInspector(clip) {
    const isVisual = clip.type === 'video' || clip.type === 'image';
    const hasAudio = clip.type === 'video' || clip.type === 'audio';
    const tIn = clip.transitionIn || { type: 'none', duration: 0.5 };
    const tOut = clip.transitionOut || { type: 'none', duration: 0.5 };

    body.innerHTML = `
      <div class="inspector-section">
        <div class="inspector-section-title">
          <span>片段資訊</span>
          <span class="field-value">${clip.duration.toFixed(2)}s</span>
        </div>
        <div style="font-size:12px;font-weight:600;color:var(--text-primary);margin-bottom:4px;word-break:break-all;">
          ${clip.name}
        </div>
        <div style="font-size:11px;color:var(--text-muted);">
          時間軸起點：${clip.startTime.toFixed(2)}s ${
            clip.type !== 'image' ? `• 素材入點：${(clip.sourceOffset || 0).toFixed(2)}s` : ''
          }
        </div>
      </div>

      ${
        isVisual
          ? `
      <div class="inspector-section">
        <div class="inspector-section-title">畫面比例與基礎轉場</div>
        <div class="field-row">
          <label class="field-label" for="sel-fit-mode">16:9 畫面適應方式</label>
          <select id="sel-fit-mode" class="select-control">
            <option value="contain" ${clip.fitMode !== 'cover' ? 'selected' : ''}>完整顯示 (保留比例補黑邊)</option>
            <option value="cover" ${clip.fitMode === 'cover' ? 'selected' : ''}>滿版填滿 16:9 (自動裁切邊緣)</option>
          </select>
        </div>

        <div class="field-row">
          <label class="field-label" for="sel-trans-in">片頭轉場 (Transition In)</label>
          <select id="sel-trans-in" class="select-control">
            ${TRANSITION_OPTIONS.map(
              (o) => `<option value="${o.value}" ${tIn.type === o.value ? 'selected' : ''}>${o.label}</option>`
            ).join('')}
          </select>
        </div>

        <div class="field-row">
          <div class="field-label">
            <span>片頭轉場秒數</span>
            <span id="val-trans-in-dur" class="field-value">${(tIn.duration || 0.5).toFixed(2)}s</span>
          </div>
          <input id="rng-trans-in-dur" type="range" min="0.2" max="2.5" step="0.1" value="${tIn.duration || 0.5}" />
        </div>

        <div class="field-row">
          <label class="field-label" for="sel-trans-out">片尾轉場 (Transition Out)</label>
          <select id="sel-trans-out" class="select-control">
            ${TRANSITION_OPTIONS.map(
              (o) => `<option value="${o.value}" ${tOut.type === o.value ? 'selected' : ''}>${o.label}</option>`
            ).join('')}
          </select>
        </div>

        <div class="field-row">
          <div class="field-label">
            <span>片尾轉場秒數</span>
            <span id="val-trans-out-dur" class="field-value">${(tOut.duration || 0.5).toFixed(2)}s</span>
          </div>
          <input id="rng-trans-out-dur" type="range" min="0.2" max="2.5" step="0.1" value="${tOut.duration || 0.5}" />
        </div>
      </div>
      `
          : ''
      }

      ${
        hasAudio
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
        updateSelectedClip((c) => {
          c.transitionIn = { ...c.transitionIn, type: e.target.value };
        }, '已套用片頭轉場');
      });

      const rngIn = body.querySelector('#rng-trans-in-dur');
      const valIn = body.querySelector('#val-trans-in-dur');
      rngIn.addEventListener('pointerdown', () => store.recordDragStart());
      rngIn.addEventListener('input', () => {
        const v = Number(rngIn.value);
        valIn.textContent = `${v.toFixed(2)}s`;
        updateSelectedClip((c) => {
          c.transitionIn = { ...c.transitionIn, duration: v };
        }, null, true);
      });

      body.querySelector('#sel-trans-out').addEventListener('change', (e) => {
        updateSelectedClip((c) => {
          c.transitionOut = { ...c.transitionOut, type: e.target.value };
        }, '已套用片尾轉場');
      });

      const rngOut = body.querySelector('#rng-trans-out-dur');
      const valOut = body.querySelector('#val-trans-out-dur');
      rngOut.addEventListener('pointerdown', () => store.recordDragStart());
      rngOut.addEventListener('input', () => {
        const v = Number(rngOut.value);
        valOut.textContent = `${v.toFixed(2)}s`;
        updateSelectedClip((c) => {
          c.transitionOut = { ...c.transitionOut, duration: v };
        }, null, true);
      });
    }

    if (hasAudio) {
      body.querySelector('#btn-clip-mute').addEventListener('click', () => {
        activeClipSignature = null; // force re-render button label
        updateSelectedClip((c) => {
          c.muted = !c.muted;
        }, '已切換片段靜音狀態');
      });

      const rngVol = body.querySelector('#rng-clip-vol');
      const valVol = body.querySelector('#val-clip-vol');
      rngVol.addEventListener('pointerdown', () => store.recordDragStart());
      rngVol.addEventListener('input', () => {
        const v = Number(rngVol.value);
        valVol.textContent = `${Math.round(v * 100)}%`;
        updateSelectedClip((c) => {
          c.volume = v;
        }, null, true);
      });

      const rngFadeIn = body.querySelector('#rng-audio-in');
      const valFadeIn = body.querySelector('#val-audio-in');
      rngFadeIn.addEventListener('pointerdown', () => store.recordDragStart());
      rngFadeIn.addEventListener('input', () => {
        const v = Number(rngFadeIn.value);
        valFadeIn.textContent = `${v.toFixed(1)}s`;
        updateSelectedClip((c) => {
          c.fadeIn = v;
        }, null, true);
      });

      const rngFadeOut = body.querySelector('#rng-audio-out');
      const valFadeOut = body.querySelector('#val-audio-out');
      rngFadeOut.addEventListener('pointerdown', () => store.recordDragStart());
      rngFadeOut.addEventListener('input', () => {
        const v = Number(rngFadeOut.value);
        valFadeOut.textContent = `${v.toFixed(1)}s`;
        updateSelectedClip((c) => {
          c.fadeOut = v;
        }, null, true);
      });
    }
  }

  function render(state, reason) {
    const selectedId = state.ui.selectedClipId;
    const clip = selectedId ? state.timeline.clips.find((c) => c.id === selectedId) : null;
    const nextSignature = clip
      ? `${clip.id}:${clip.type}:${clip.muted}`
      : `empty:${state.timeline.settings.resolution}`;

    // Skip rebuilding DOM during live typing/slider drag on the exact same clip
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
      renderMediaClipInspector(clip);
    }
  }

  store.subscribe(render);
  render(store.getState(), 'init');
}
