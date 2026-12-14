(function () {
  function float32To16kBase64(float32Arr, inputSampleRate) {
    const targetRate = 16000;
    let samples;
    if (inputSampleRate === targetRate) {
      samples = float32Arr;
    } else {
      const ratio = inputSampleRate / targetRate;
      const newLen = Math.max(1, Math.floor(float32Arr.length / ratio));
      samples = new Float32Array(newLen);
      for (let i = 0; i < newLen; i += 1) {
        const srcIdx = i * ratio;
        const idx0 = Math.floor(srcIdx);
        const idx1 = Math.min(float32Arr.length - 1, idx0 + 1);
        const frac = srcIdx - idx0;
        samples[i] = float32Arr[idx0] * (1 - frac) + float32Arr[idx1] * frac;
      }
    }

    const pcm = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i += 1) {
      const clamped = Math.max(-1, Math.min(1, samples[i]));
      pcm[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    }

    const bytes = new Uint8Array(pcm.buffer);
    let binary = '';
    const chunkSize = 0x4000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function open(ctx) {
    const {
      EXPENSE_CATEGORIES,
      el,
      formatCents,
      getCurrencySymbol,
      getTodayDate,
      parseDollarsToCents,
      setFormError,
      openDialog,
      closeDialog,
      announce,
    } = window.LedgerUtils;

    const sym = getCurrencySymbol();
    const bodyWrap = el('div', { className: 'form-stack' });
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });

    let liveEs = null;
    let liveSessionId = null;
    let mediaStream = null;
    let audioCtx = null;
    let scriptNode = null;
    let listening = false;
    let destroyed = false;
    let pendingPcmChunks = [];
    let sendChain = Promise.resolve();

    const stopCaptureNodes = () => {
      listening = false;
      try {
        scriptNode?.disconnect?.();
      } catch {}
      scriptNode = null;
      try {
        audioCtx?.close?.();
      } catch {}
      audioCtx = null;
      if (mediaStream) {
        mediaStream.getTracks().forEach((t) => t.stop());
        mediaStream = null;
      }
      pendingPcmChunks = [];
    };

    const cleanupAudio = async (flushEnd = false) => {
      const activeId = liveSessionId;
      stopCaptureNodes();
      if (flushEnd && activeId) {
        try {
          await sendChain.catch(() => {});
          await window.LedgerApi.endVoiceLive(activeId);
        } catch {}
      }
      liveSessionId = null;
      try {
        liveEs?.close?.();
      } catch {}
      liveEs = null;
    };

    const dlg = document.getElementById('app-dialog');
    const onDlgClose = () => {
      destroyed = true;
      cleanupAudio(Boolean(liveSessionId));
      dlg?.removeEventListener('close', onDlgClose);
    };
    dlg?.addEventListener('close', onDlgClose);

    function renderStep1(initialTranscript = '') {
      setFormError(errorBox, '');
      let committedText = String(initialTranscript || '').trim();
      let interimText = '';
      let mode = committedText ? 'captions' : 'idle';

      const micBtn = el(
        'button',
        { type: 'button', className: 'voice-mic-btn', 'aria-label': 'Start listening' },
        el('span', { className: 'material-symbols-outlined', textContent: 'mic' })
      );
      const idleStatusEl = el('p', {
        className: 'voice-status-text',
        textContent: 'Tap the mic and speak naturally',
      });
      const micStage = el('div', { className: 'voice-mic-stage' }, micBtn, idleStatusEl);

      const liveDot = el('span', { className: 'voice-live-dot', 'aria-hidden': 'true' });
      const liveLabel = el('span', { textContent: 'Connecting...' });
      const liveBadge = el('span', { className: 'voice-live-badge' }, liveDot, liveLabel);
      const editTitleEl = el('span', { className: 'voice-edit-heading hidden', textContent: 'Edit command' });
      const editCaptionBtn = el(
        'button',
        { type: 'button', id: 'voice-edit-caption-btn', className: 'voice-edit-pill', textContent: 'Edit' }
      );
      const captionTopbar = el('div', { className: 'voice-caption-topbar' }, liveBadge, editTitleEl, editCaptionBtn);

      const captionPlaceholder = el('span', {
        className: 'voice-caption-placeholder',
        textContent: 'Listening...',
      });
      const captionCommittedSpan = el('span');
      const captionInterimSpan = el('span', { className: 'voice-caption-interim' });
      const captionTextWrap = el(
        'div',
        { className: 'voice-caption-text', 'aria-live': 'polite' },
        captionPlaceholder
      );
      const captionScroll = el('div', { className: 'voice-caption-scroll' }, captionTextWrap);
      const captionStage = el('div', { className: 'voice-caption-stage' }, captionScroll);

      const transcriptInput = el('textarea', {
        id: 'voice-transcript',
        className: 'voice-transcript-box',
        placeholder: 'Type or edit your command...',
        value: committedText,
      });
      transcriptInput.addEventListener('input', () => {
        if (!listening) {
          committedText = transcriptInput.value.trim();
          interimText = '';
        }
      });

      const stopResumeBtn = el(
        'button',
        { type: 'button', id: 'voice-stop-resume-btn', className: 'voice-stop-pill' },
        el('span', { className: 'material-symbols-outlined', style: 'font-size:18px;', textContent: 'stop' }),
        el('span', { textContent: 'Stop' })
      );
      const useMicFromEditBtn = el(
        'button',
        { type: 'button', id: 'voice-use-mic-btn', className: 'voice-stop-pill is-idle' },
        el('span', { className: 'material-symbols-outlined', style: 'font-size:18px;', textContent: 'mic' }),
        el('span', { textContent: 'Speak' })
      );
      const analyzeBtn = el('button', {
        type: 'button',
        id: 'voice-analyze-btn',
        className: 'btn btn-primary',
        textContent: 'Review & Continue',
      });
      const controlsRow = el('div', { className: 'voice-caption-controls' });

      const getCombinedText = () => [committedText, interimText].filter(Boolean).join(' ').trim();

      const syncCaptionContent = () => {
        transcriptInput.value = getCombinedText();
        const hasAny = Boolean(committedText || interimText);
        if (!hasAny) {
          captionPlaceholder.textContent = listening ? 'Listening...' : 'Nothing captured yet';
          captionTextWrap.replaceChildren(captionPlaceholder);
        } else {
          captionCommittedSpan.textContent = committedText ? (interimText ? `${committedText} ` : committedText) : '';
          captionInterimSpan.textContent = interimText;
          captionTextWrap.replaceChildren(captionCommittedSpan, captionInterimSpan);
        }
        captionScroll.scrollTop = captionScroll.scrollHeight;
      };

      const renderStage = () => {
        syncCaptionContent();
        liveBadge.classList.toggle('hidden', mode !== 'captions');
        editTitleEl.classList.toggle('hidden', mode !== 'edit');
        editCaptionBtn.classList.toggle('is-done', mode === 'edit');
        editCaptionBtn.textContent = mode === 'edit' ? 'Done' : 'Edit';
        if (mode === 'idle') {
          bodyWrap.replaceChildren(captionTopbar, errorBox, micStage);
          return;
        }
        if (mode === 'edit') {
          controlsRow.replaceChildren(useMicFromEditBtn, analyzeBtn);
          bodyWrap.replaceChildren(captionTopbar, errorBox, transcriptInput, controlsRow);
          return;
        }
        controlsRow.replaceChildren(stopResumeBtn, analyzeBtn);
        bodyWrap.replaceChildren(captionTopbar, errorBox, captionStage, controlsRow);
      };

      const syncMicUi = (isOn, badgeText, idleFallbackMsg) => {
        listening = isOn;
        liveBadge.classList.toggle('is-active', isOn);
        if (badgeText) liveLabel.textContent = badgeText;
        if (idleFallbackMsg) idleStatusEl.textContent = idleFallbackMsg;

        stopResumeBtn.classList.toggle('is-idle', !isOn);
        stopResumeBtn.querySelector('.material-symbols-outlined').textContent = isOn ? 'stop' : 'mic';
        stopResumeBtn.querySelector('span:last-child').textContent = isOn ? 'Stop' : 'Speak';
        syncCaptionContent();
      };

      const enqueuePcmUpload = (b64) => {
        if (!liveSessionId || !b64) {
          if (pendingPcmChunks.length < 25) pendingPcmChunks.push(b64);
          return;
        }
        const sid = liveSessionId;
        sendChain = sendChain
          .then(() => {
            if (!liveSessionId || liveSessionId !== sid || destroyed) return null;
            return window.LedgerApi.sendVoiceLiveAudio(sid, {
              data: b64,
              mimeType: 'audio/pcm;rate=16000',
            });
          })
          .catch(() => {});
      };

      const startLiveTranscribe = async () => {
        setFormError(errorBox, '');
        if (!navigator.mediaDevices?.getUserMedia) {
          syncMicUi(false, 'Unavailable', 'Microphone requires HTTPS');
          setFormError(errorBox, 'Microphone requires HTTPS. Use Type instead.');
          return;
        }
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) {
          syncMicUi(false, 'Unsupported', 'Audio capture unsupported');
          setFormError(errorBox, 'Browser audio capture unsupported. Use Type instead.');
          return;
        }

        // Create and resume AudioContext synchronously inside click gesture for Mobile Chrome/Safari
        try {
          audioCtx = new AC();
          audioCtx.resume?.().catch(() => {});
        } catch {
          syncMicUi(false, 'Audio error', 'Could not start microphone');
          return;
        }

        try {
          interimText = '';
          pendingPcmChunks = [];
          mode = 'captions';
          syncMicUi(true, 'Connecting...');
          renderStage();

          mediaStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
          if (audioCtx.state === 'suspended') {
            await audioCtx.resume().catch(() => {});
          }

          const source = audioCtx.createMediaStreamSource(mediaStream);
          scriptNode = audioCtx.createScriptProcessor(4096, 1, 1);
          let sampleAccum = [];
          let sampleAccumLen = 0;
          const flushThreshold = Math.max(4096, Math.round((audioCtx.sampleRate || 48000) * 0.18));

          scriptNode.onaudioprocess = (e) => {
            if (!listening) return;
            const channel = e.inputBuffer.getChannelData(0);
            sampleAccum.push(new Float32Array(channel));
            sampleAccumLen += channel.length;
            if (sampleAccumLen >= flushThreshold) {
              const merged = new Float32Array(sampleAccumLen);
              let off = 0;
              for (const part of sampleAccum) {
                merged.set(part, off);
                off += part.length;
              }
              sampleAccum = [];
              sampleAccumLen = 0;
              enqueuePcmUpload(float32To16kBase64(merged, audioCtx.sampleRate));
            }
          };
          source.connect(scriptNode);
          scriptNode.connect(audioCtx.destination);

          liveEs = new EventSource('/api/voice/live/stream');

          liveEs.onmessage = (ev) => {
            try {
              const msg = JSON.parse(ev.data);
              if (msg.type === 'session' && msg.sessionId) {
                liveSessionId = msg.sessionId;
                const queued = pendingPcmChunks.splice(0, pendingPcmChunks.length);
                queued.forEach((b64) => enqueuePcmUpload(b64));
              } else if (msg.type === 'ready') {
                syncMicUi(true, 'Listening live');
              } else if (msg.type === 'interim' && msg.text) {
                interimText = msg.text.trim();
                syncCaptionContent();
              } else if (msg.type === 'transcript' && msg.text) {
                const fin = msg.text.trim();
                committedText = committedText ? `${committedText} ${fin}` : fin;
                interimText = '';
                syncCaptionContent();
              } else if (msg.type === 'error') {
                setFormError(errorBox, msg.message || 'Live transcription error.');
                cleanupAudio(false);
                syncMicUi(false, 'Disconnected');
              }
            } catch {}
          };

          liveEs.onerror = () => {
            if (!destroyed && listening) {
              setFormError(errorBox, 'Live transcription disconnected. Tap Speak to retry.');
              cleanupAudio(false);
              syncMicUi(false, 'Disconnected');
            }
          };
        } catch (err) {
          await cleanupAudio(false);
          mode = committedText ? 'captions' : 'idle';
          const denied = err?.name === 'NotAllowedError';
          setFormError(errorBox, denied ? 'Mic permission denied.' : 'Microphone unavailable.');
          syncMicUi(false, 'Stopped', 'Tap the mic and speak naturally');
          renderStage();
        }
      };

      const stopAndFinalize = async () => {
        stopResumeBtn.disabled = true;
        syncMicUi(false, 'Finalizing...');
        await cleanupAudio(true);
        if (interimText) {
          committedText = committedText ? `${committedText} ${interimText}` : interimText;
          interimText = '';
        }
        stopResumeBtn.disabled = false;
        syncMicUi(false, 'Ready');
      };

      micBtn.addEventListener('click', () => startLiveTranscribe());

      stopResumeBtn.addEventListener('click', () => {
        if (listening) {
          stopAndFinalize();
        } else {
          startLiveTranscribe();
        }
      });

      editCaptionBtn.addEventListener('click', () => {
        if (mode === 'edit') {
          committedText = transcriptInput.value.trim();
          interimText = '';
          mode = committedText ? 'captions' : 'idle';
          renderStage();
          return;
        }
        if (listening) {
          if (interimText) {
            committedText = committedText ? `${committedText} ${interimText}` : interimText;
            interimText = '';
          }
          cleanupAudio(false);
          syncMicUi(false, 'Ready');
        }
        mode = 'edit';
        renderStage();
        transcriptInput.focus();
      });

      useMicFromEditBtn.addEventListener('click', () => {
        committedText = transcriptInput.value.trim();
        interimText = '';
        startLiveTranscribe();
      });

      analyzeBtn.addEventListener('click', async () => {
        if (listening) {
          analyzeBtn.disabled = true;
          analyzeBtn.textContent = 'Finalizing...';
          await stopAndFinalize();
        }
        setFormError(errorBox, '');
        const text = getCombinedText();
        if (!text) {
          analyzeBtn.disabled = false;
          analyzeBtn.textContent = 'Review & Continue';
          return setFormError(errorBox, 'Speak into the mic or tap Edit to enter a command.');
        }
        analyzeBtn.disabled = true;
        analyzeBtn.textContent = 'Understanding...';
        try {
          const res = await window.LedgerApi.parseVoiceCommand({ transcript: text });
          if (res?.parsed?.action === 'navigate') {
            if (res.parsed.group_id) {
              ctx.state.selectedGroupId = res.parsed.group_id;
              ctx.state.groupsViewMode = 'detail';
            }
            closeDialog();
            announce(res.parsed.summary || `Opening ${res.parsed.view}`, 'info');
            await ctx.navigate(res.parsed.view, { focus: true });
            return;
          }
          renderConfirmation(res);
        } catch (err) {
          setFormError(errorBox, err?.message || 'Could not understand command.');
          analyzeBtn.disabled = false;
          analyzeBtn.textContent = 'Review & Continue';
        }
      });

      renderStage();
    }

    function renderConfirmation(res) {
      const parsed = res?.parsed || {};
      const voiceCtx = res?.context || {
        groups: [],
        recentGroupExpenses: [],
        goals: [],
        recentExpenses: [],
        activeLoans: [],
        userId: ctx.user?.id,
      };
      setFormError(errorBox, '');

      const toggleMissingEl = (node, missingFlag) => {
        if (!node) return;
        node.classList.toggle('voice-missing-field', Boolean(missingFlag));
      };
      const hasPositiveCents = (val) => {
        const cents = parseDollarsToCents(val, { allowZero: false });
        return Number.isInteger(cents) && cents > 0;
      };
      const hasNonNegCents = (val) => {
        const cents = parseDollarsToCents(val, { allowZero: true });
        return Number.isInteger(cents) && cents >= 0;
      };

      const hintBanner = el('div', { id: 'voice-remaining-banner', className: 'voice-status-banner' });

      const backBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary',
        textContent: 'Back',
        onClick: () => renderStep1(res.transcript || ''),
      });
      const confirmBtn = el('button', {
        type: 'submit',
        id: 'voice-confirm-submit',
        className: 'btn btn-primary',
        textContent: 'Confirm & Save',
      });

      const createExpenseFields = (item, itemMissing, prefix, { includeRecurring = false } = {}) => {
        const amtIn = el('input', {
          id: `${prefix}-amt`,
          type: 'text',
          inputMode: 'decimal',
          value: item.amount_cents ? (item.amount_cents / 100).toFixed(2) : '',
          placeholder: '0.00',
          className: `tabular-nums ${itemMissing.has('amount_cents') ? 'voice-missing-field' : ''}`.trim(),
        });
        let catTouched = !itemMissing.has('category');
        const catSel = el('select', { id: `${prefix}-cat`, className: !catTouched ? 'voice-missing-field' : '' });
        catSel.addEventListener('change', () => {
          catTouched = true;
          toggleMissingEl(catSel, false);
        });
        EXPENSE_CATEGORIES.forEach((c) => catSel.appendChild(el('option', { value: c, textContent: c })));
        catSel.value = EXPENSE_CATEGORIES.includes(item.category) ? item.category : 'Other';
        const dateIn = el('input', {
          id: `${prefix}-date`,
          type: 'date',
          value: item.expense_date || getTodayDate(),
        });
        const noteIn = el('input', {
          id: `${prefix}-note`,
          type: 'text',
          value: item.note || '',
          placeholder: 'Expense note',
        });
        const nodes = [
          el('div', { className: 'field' }, el('label', { htmlFor: amtIn.id, textContent: `Amount (${sym})` }), amtIn),
          el('div', { className: 'field' }, el('label', { htmlFor: catSel.id, textContent: 'Category' }), catSel),
          el('div', { className: 'field' }, el('label', { htmlFor: dateIn.id, textContent: 'Date' }), dateIn),
          el('div', { className: 'field' }, el('label', { htmlFor: noteIn.id, textContent: 'Note' }), noteIn),
        ];
        let recCheck = null;
        if (includeRecurring) {
          recCheck = el('input', { id: `${prefix}-rec`, type: 'checkbox', checked: Boolean(item.is_recurring) });
          nodes.push(
            el('label', { className: 'sub-tile', style: 'padding: 8px 10px; cursor: pointer;' },
              el('span', { style: 'font-size: 0.8125rem; font-weight: 600;', textContent: 'Also save as monthly recurring bill' }),
              recCheck
            )
          );
        }
        return {
          amtIn,
          catSel,
          dateIn,
          noteIn,
          recCheck,
          isCategoryPending: () => !catTouched,
          wrap: el('div', { className: 'form-stack', style: 'gap: 10px;' }, ...nodes),
        };
      };

      const buildActionController = (act, idPrefix, { isBatch = false } = {}) => {
        const actMissing = new Set(act.missingFields || []);
        const actionType = act.action || 'create_expense';

        if (actionType === 'create_shared_expense') {
          const groups = voiceCtx.groups || [];
          const gId = isBatch ? `${idPrefix}-group` : 'vc-group';
          const dId = isBatch ? `${idPrefix}-desc` : 'vc-desc';
          const tId = isBatch ? `${idPrefix}-total` : 'vc-total';
          const dtId = isBatch ? `${idPrefix}-date` : 'vc-date';
          const pbId = isBatch ? `${idPrefix}-paidby` : 'vc-paidby';

          const groupSelect = el('select', { id: gId, className: actMissing.has('group_id') ? 'voice-missing-field' : '' });
          groupSelect.appendChild(el('option', { value: '', textContent: 'Select group...' }));
          groups.forEach((g) => groupSelect.appendChild(el('option', { value: String(g.id), textContent: g.name })));
          if (act.group_id) groupSelect.value = String(act.group_id);

          const descInput = el('input', {
            id: dId,
            type: 'text',
            value: act.description || '',
            placeholder: 'e.g. Hostel dinner',
            className: actMissing.has('description') ? 'voice-missing-field' : '',
          });
          const totalInput = el('input', {
            id: tId,
            type: 'text',
            inputMode: 'decimal',
            className: `tabular-nums ${actMissing.has('total_cents') ? 'voice-missing-field' : ''}`.trim(),
            value: act.total_cents ? (act.total_cents / 100).toFixed(2) : '',
            placeholder: '0.00',
          });
          const dateInput = el('input', { id: dtId, type: 'date', value: act.expense_date || getTodayDate() });
          const paidBySelect = el('select', { id: pbId });

          let splitMode = act.split_type === 'custom' ? 'custom' : 'equal';
          const eqBtn = el('button', { type: 'button', className: `tab-btn ${splitMode === 'equal' ? 'active' : ''}`, textContent: 'Equal Split' });
          const cuBtn = el('button', { type: 'button', className: `tab-btn ${splitMode === 'custom' ? 'active' : ''}`, textContent: 'Custom Splits' });
          const splitBox = el('div', { className: 'form-stack', style: 'gap: 6px;' });
          const remBadge = el('span', { className: 'badge badge-neutral tabular-nums', style: 'align-self: flex-start;' });

          const prefillMap = new Map((act.splits || []).map((s) => [Number(s.user_id), Number(s.share_cents || 0)]));
          const preParticipants = new Set((act.participant_ids || []).map(Number));

          const updateCustomSummary = () => {
            if (splitMode !== 'custom') {
              remBadge.classList.add('hidden');
              return;
            }
            remBadge.classList.remove('hidden');
            const tot = parseDollarsToCents(totalInput.value, { allowZero: true }) || 0;
            const sum = Array.from(splitBox.querySelectorAll('.vc-custom-amt')).reduce(
              (acc, inp) => acc + (parseDollarsToCents(inp.value, { allowZero: true }) || 0),
              0
            );
            const diff = tot - sum;
            remBadge.className = `badge tabular-nums ${diff === 0 && tot > 0 ? 'badge-confirmed' : 'badge-pending'}`;
            remBadge.textContent = diff === 0 && tot > 0 ? `Matched (${formatCents(tot)})` : `${diff > 0 ? 'Remaining' : 'Over by'}: ${formatCents(Math.abs(diff))}`;
          };

          const renderMembersUi = () => {
            const g = groups.find((x) => Number(x.id) === Number(groupSelect.value));
            const members = g ? g.members : [];
            paidBySelect.replaceChildren(
              ...members.map((m) => el('option', { value: String(m.id), textContent: m.id === voiceCtx.userId ? `${m.name} (You)` : m.name }))
            );
            if (members.some((m) => m.id === Number(act.paid_by))) paidBySelect.value = String(act.paid_by);
            if (members.length === 0) {
              splitBox.replaceChildren(el('p', { className: 'muted', style: 'margin: 0; font-size: 0.78rem;', textContent: 'Choose a group to assign splits.' }));
              remBadge.classList.add('hidden');
              return;
            }
            splitBox.replaceChildren(
              ...members.map((m) => {
                if (splitMode === 'equal') {
                  const checked = preParticipants.size === 0 || preParticipants.has(m.id);
                  return el('label', { className: 'sub-tile', style: 'padding: 8px 10px; cursor: pointer;' },
                    el('span', { style: 'font-size: 0.85rem; font-weight: 600;', textContent: m.id === voiceCtx.userId ? `${m.name} (You)` : m.name }),
                    el('input', { type: 'checkbox', className: 'vc-eq-check', value: String(m.id), checked })
                  );
                }
                const pre = prefillMap.get(m.id);
                const amtInp = el('input', {
                  type: 'text',
                  inputMode: 'decimal',
                  className: `tabular-nums vc-custom-amt ${actMissing.has('splits') && !pre ? 'voice-missing-field' : ''}`.trim(),
                  dataset: { userId: String(m.id) },
                  placeholder: '0.00',
                  value: pre > 0 ? (pre / 100).toFixed(2) : '',
                  style: 'width: 110px;',
                });
                amtInp.addEventListener('input', updateCustomSummary);
                return el('div', { className: 'sub-tile', style: 'padding: 6px 10px;' },
                  el('span', { style: 'font-size: 0.85rem; font-weight: 600;', textContent: m.id === voiceCtx.userId ? `${m.name} (You)` : m.name }),
                  amtInp
                );
              })
            );
            updateCustomSummary();
          };

          eqBtn.addEventListener('click', () => { splitMode = 'equal'; eqBtn.classList.add('active'); cuBtn.classList.remove('active'); renderMembersUi(); eqBtn.closest('form')?.dispatchEvent(new Event('change')); });
          cuBtn.addEventListener('click', () => { splitMode = 'custom'; cuBtn.classList.add('active'); eqBtn.classList.remove('active'); renderMembersUi(); cuBtn.closest('form')?.dispatchEvent(new Event('change')); });
          groupSelect.addEventListener('change', renderMembersUi);
          totalInput.addEventListener('input', updateCustomSummary);
          renderMembersUi();

          let built = null;
          return {
            badgeLabel: 'Group Split',
            submitLabel: 'Confirm & Save',
            getStatus() {
              const req = [];
              const gid = Number(groupSelect.value);
              const desc = descInput.value.trim();
              const totOk = hasPositiveCents(totalInput.value);
              toggleMissingEl(groupSelect, !gid);
              toggleMissingEl(descInput, !desc);
              toggleMissingEl(totalInput, !totOk);
              if (!gid) req.push('Group');
              if (!desc) req.push('Description');
              if (!totOk) req.push('Total Amount');
              if (gid) {
                if (splitMode === 'equal') {
                  const pCount = splitBox.querySelectorAll('.vc-eq-check:checked').length;
                  if (pCount === 0) req.push('Split Members');
                } else {
                  const tot = parseDollarsToCents(totalInput.value, { allowZero: false }) || 0;
                  const customInputs = Array.from(splitBox.querySelectorAll('.vc-custom-amt'));
                  const sum = customInputs.reduce((acc, inp) => acc + (parseDollarsToCents(inp.value || '0', { allowZero: true }) || 0), 0);
                  const splitMismatch = tot <= 0 || sum !== tot;
                  customInputs.forEach((inp) => toggleMissingEl(inp, splitMismatch && !inp.value.trim()));
                  if (splitMismatch) req.push('Split Amounts');
                }
              }
              return { required: req, optional: [] };
            },
            element: el('div', { className: 'form-stack', style: 'gap: 10px;' },
              el('div', { className: 'field' }, el('label', { htmlFor: gId, textContent: 'Group' }), groupSelect),
              el('div', { className: 'field' }, el('label', { htmlFor: dId, textContent: 'Description' }), descInput),
              el('div', { className: 'grid-2-tight' },
                el('div', { className: 'field' }, el('label', { htmlFor: tId, textContent: `Total (${sym})` }), totalInput),
                el('div', { className: 'field' }, el('label', { htmlFor: dtId, textContent: 'Date' }), dateInput)
              ),
              el('div', { className: 'field' }, el('label', { htmlFor: pbId, textContent: 'Paid By' }), paidBySelect),
              el('div', { className: 'tab-row' }, eqBtn, cuBtn),
              remBadge,
              splitBox
            ),
            validate() {
              const gid = Number(groupSelect.value);
              const desc = descInput.value.trim();
              const tot = parseDollarsToCents(totalInput.value, { allowZero: false });
              if (!gid) return { el: groupSelect, msg: 'Please choose a group.' };
              if (!desc) return { el: descInput, msg: 'Please enter a bill description.' };
              if (!Number.isInteger(tot) || tot <= 0) return { el: totalInput, msg: 'Please enter a valid total amount.' };
              const payload = {
                description: desc,
                total_cents: tot,
                paid_by: Number(paidBySelect.value),
                split_type: splitMode,
                expense_date: dateInput.value || getTodayDate(),
              };
              if (splitMode === 'equal') {
                const pIds = Array.from(splitBox.querySelectorAll('.vc-eq-check:checked')).map((c) => Number(c.value));
                if (pIds.length === 0) return { el: splitBox, msg: 'Select at least one member to split with.' };
                payload.participant_ids = pIds;
              } else {
                const splits = Array.from(splitBox.querySelectorAll('.vc-custom-amt')).map((inp) => ({
                  user_id: Number(inp.dataset.userId),
                  share_cents: parseDollarsToCents(inp.value || '0', { allowZero: true }) || 0,
                }));
                const sum = splits.reduce((acc, s) => acc + s.share_cents, 0);
                if (sum !== tot) return { el: splitBox, msg: `Custom splits (${formatCents(sum)}) must add up to ${formatCents(tot)}.` };
                payload.splits = splits;
              }
              built = { gid, payload };
              return null;
            },
            async execute() {
              await window.LedgerApi.createSharedExpense(built.gid, built.payload);
              ctx.state.selectedGroupId = built.gid;
              ctx.state.groupsViewMode = 'detail';
              return `Added group bill "${built.payload.description}"`;
            },
          };
        }

        if (actionType === 'create_loan') {
          const dId = isBatch ? `${idPrefix}-loan-dir` : 'vc-loan-dir';
          const fId = isBatch ? `${idPrefix}-loan-friend` : 'vc-loan-friend';
          const aId = isBatch ? `${idPrefix}-loan-amt` : 'vc-loan-amt';
          const duId = isBatch ? `${idPrefix}-loan-due` : 'vc-loan-due';
          const nId = isBatch ? `${idPrefix}-loan-note` : 'vc-loan-note';

          const dirSelect = el('select', { id: dId },
            el('option', { value: 'lent', textContent: 'I Lent (Friend owes me)' }),
            el('option', { value: 'borrowed', textContent: 'I Borrowed (I owe friend)' })
          );
          dirSelect.value = act.direction || 'lent';
          const friendIn = el('input', {
            id: fId,
            type: 'text',
            value: act.counterparty_name || '',
            placeholder: 'Friend name',
            className: actMissing.has('counterparty_name') ? 'voice-missing-field' : '',
          });
          const amtIn = el('input', {
            id: aId,
            type: 'text',
            inputMode: 'decimal',
            value: act.amount_cents ? (act.amount_cents / 100).toFixed(2) : '',
            placeholder: '0.00',
            className: `tabular-nums ${actMissing.has('amount_cents') ? 'voice-missing-field' : ''}`.trim(),
          });
          const dueIn = el('input', {
            id: duId,
            type: 'date',
            value: act.due_date || getTodayDate(),
            className: actMissing.has('due_date') ? 'voice-missing-field' : '',
          });
          const noteIn = el('input', { id: nId, type: 'text', value: act.note || '', placeholder: 'Optional note' });

          let dueTouched = !actMissing.has('due_date');
          dueIn.addEventListener('change', () => {
            dueTouched = true;
            toggleMissingEl(dueIn, false);
          });

          let built = null;
          return {
            badgeLabel: 'Loan',
            submitLabel: 'Confirm & Save',
            getStatus() {
              const req = [];
              const hasFriend = Boolean(friendIn.value.trim());
              const hasAmt = hasPositiveCents(amtIn.value);
              toggleMissingEl(friendIn, !hasFriend);
              toggleMissingEl(amtIn, !hasAmt);
              if (!hasFriend) req.push('Friend Name');
              if (!hasAmt) req.push('Amount');
              return { required: req, optional: dueTouched ? [] : ['Due Date (defaulted to today)'] };
            },
            element: el('div', { className: 'form-stack', style: 'gap: 10px;' },
              el('div', { className: 'field' }, el('label', { htmlFor: dId, textContent: 'Direction' }), dirSelect),
              el('div', { className: 'field' }, el('label', { htmlFor: fId, textContent: 'Friend Name' }), friendIn),
              el('div', { className: 'grid-2-tight' },
                el('div', { className: 'field' }, el('label', { htmlFor: aId, textContent: `Amount (${sym})` }), amtIn),
                el('div', { className: 'field' }, el('label', { htmlFor: duId, textContent: 'Due Date' }), dueIn)
              ),
              el('div', { className: 'field' }, el('label', { htmlFor: nId, textContent: 'Note' }), noteIn)
            ),
            validate() {
              const cents = parseDollarsToCents(amtIn.value, { allowZero: false });
              if (!friendIn.value.trim()) return { el: friendIn, msg: 'Friend name is required.' };
              if (!Number.isInteger(cents) || cents <= 0) return { el: amtIn, msg: 'Enter a valid loan amount.' };
              built = {
                direction: dirSelect.value,
                counterparty_name: friendIn.value.trim(),
                amount_cents: cents,
                due_date: dueIn.value || getTodayDate(),
                note: noteIn.value.trim(),
              };
              return null;
            },
            async execute() {
              await window.LedgerApi.createLoan(built);
              return 'Loan logged via Voice!';
            },
          };
        }

        if (actionType === 'create_group') {
          const nId = isBatch ? `${idPrefix}-grp-name` : 'vc-grp-name';
          const nameIn = el('input', {
            id: nId,
            type: 'text',
            value: act.name || '',
            placeholder: 'e.g. Hostel Flat 4B',
            className: actMissing.has('name') ? 'voice-missing-field' : '',
          });
          let groupName = '';
          return {
            badgeLabel: 'New Group',
            submitLabel: 'Create Group',
            getStatus() {
              const ok = Boolean(nameIn.value.trim());
              toggleMissingEl(nameIn, !ok);
              return { required: ok ? [] : ['Group Name'], optional: [] };
            },
            element: el('div', { className: 'field' }, el('label', { htmlFor: nId, textContent: 'Group Name' }), nameIn),
            validate() {
              groupName = nameIn.value.trim();
              if (!groupName) return { el: nameIn, msg: 'Group name is required.' };
              return null;
            },
            async execute() {
              const resGrp = await window.LedgerApi.createGroup({ name: groupName });
              if (resGrp?.group?.id) {
                ctx.state.selectedGroupId = resGrp.group.id;
                ctx.state.groupsViewMode = 'detail';
              }
              return `Created group "${groupName}"`;
            },
          };
        }

        if (actionType === 'delete_shared_expense') {
          const bills = voiceCtx.recentGroupExpenses || [];
          const selId = isBatch ? `${idPrefix}-del-sb` : 'vc-del-sb';
          const billSel = el('select', { id: selId, className: actMissing.has('expense_id') ? 'voice-missing-field' : '' });
          billSel.appendChild(el('option', { value: '', textContent: bills.length ? 'Select group bill to delete...' : 'No group bills found' }));
          bills.forEach((b) => {
            billSel.appendChild(el('option', {
              value: String(b.id),
              textContent: `${b.group_name}: ${b.description} (${formatCents(b.total_cents)})`,
            }));
          });
          if (act.expense_id) billSel.value = String(act.expense_id);
          const preview = el('div', { className: 'voice-danger-card' });
          const syncP = () => {
            const hit = bills.find((b) => String(b.id) === billSel.value);
            preview.replaceChildren(
              hit
                ? el('strong', { textContent: `${hit.description} · ${formatCents(hit.total_cents)} (${hit.group_name})` })
                : el('span', { textContent: 'Select a pending group bill above to delete.' })
            );
          };
          billSel.addEventListener('change', syncP);
          syncP();
          let targetBill = null;
          return {
            badgeLabel: 'Delete Group Bill',
            submitLabel: 'Confirm Delete',
            submitClass: 'btn btn-danger',
            getStatus() {
              const ok = Boolean(billSel.value);
              toggleMissingEl(billSel, !ok);
              return { required: ok ? [] : ['Group Bill'], optional: [] };
            },
            element: el('div', { className: 'form-stack', style: 'gap: 10px;' },
              el('div', { className: 'field' }, el('label', { htmlFor: selId, textContent: 'Group Bill' }), billSel),
              preview
            ),
            validate() {
              targetBill = bills.find((b) => String(b.id) === billSel.value);
              if (!targetBill) return { el: billSel, msg: 'Choose a group bill to delete.' };
              return null;
            },
            async execute() {
              await window.LedgerApi.deleteSharedExpense(targetBill.group_id, targetBill.id);
              return 'Group bill deleted via Voice!';
            },
          };
        }

        if (actionType === 'create_group_loan') {
          const groups = voiceCtx.groups || [];
          const gId = isBatch ? `${idPrefix}-gl-grp` : 'vc-gl-group';
          const mId = isBatch ? `${idPrefix}-gl-mode` : 'vc-gl-mode';
          const fId = isBatch ? `${idPrefix}-gl-friend` : 'vc-gl-friend';
          const aId = isBatch ? `${idPrefix}-gl-amt` : 'vc-gl-amt';
          const nId = isBatch ? `${idPrefix}-gl-note` : 'vc-gl-note';

          const gSel = el('select', { id: gId, className: actMissing.has('group_id') ? 'voice-missing-field' : '' });
          gSel.appendChild(el('option', { value: '', textContent: 'Select group...' }));
          groups.forEach((g) => gSel.appendChild(el('option', { value: String(g.id), textContent: g.name })));
          if (act.group_id) gSel.value = String(act.group_id);

          const modeSel = el('select', { id: mId },
            el('option', { value: 'borrow', textContent: 'I Borrowed' }),
            el('option', { value: 'lend', textContent: 'I Lent' })
          );
          modeSel.value = act.mode || 'borrow';
          const fSel = el('select', { id: fId, className: actMissing.has('friend_id') ? 'voice-missing-field' : '' });
          const fillFriends = () => {
            const g = groups.find((x) => Number(x.id) === Number(gSel.value));
            const others = g ? g.members.filter((m) => m.id !== voiceCtx.userId) : [];
            fSel.replaceChildren(
              el('option', { value: '', textContent: 'Select friend...' }),
              ...others.map((m) => el('option', { value: String(m.id), textContent: m.name }))
            );
            if (act.friend_id && others.some((m) => m.id === Number(act.friend_id))) fSel.value = String(act.friend_id);
          };
          gSel.addEventListener('change', fillFriends);
          fillFriends();

          const amtIn = el('input', {
            id: aId,
            type: 'text',
            inputMode: 'decimal',
            value: act.amount_cents ? (act.amount_cents / 100).toFixed(2) : '',
            className: `tabular-nums ${actMissing.has('amount_cents') ? 'voice-missing-field' : ''}`.trim(),
          });
          const noteIn = el('input', { id: nId, type: 'text', value: act.note || '', placeholder: 'Optional note' });

          let built = null;
          return {
            badgeLabel: 'Group QR Loan',
            submitLabel: 'Create QR Request',
            getStatus() {
              const req = [];
              const gid = Number(gSel.value);
              const fid = Number(fSel.value);
              const hasAmt = hasPositiveCents(amtIn.value);
              toggleMissingEl(gSel, !gid);
              toggleMissingEl(fSel, !fid);
              toggleMissingEl(amtIn, !hasAmt);
              if (!gid) req.push('Group');
              if (!fid) req.push('Friend');
              if (!hasAmt) req.push('Amount');
              return { required: req, optional: [] };
            },
            element: el('div', { className: 'form-stack', style: 'gap: 10px;' },
              el('div', { className: 'field' }, el('label', { htmlFor: gId, textContent: 'Group' }), gSel),
              el('div', { className: 'grid-2-tight' },
                el('div', { className: 'field' }, el('label', { htmlFor: mId, textContent: 'Direction' }), modeSel),
                el('div', { className: 'field' }, el('label', { htmlFor: fId, textContent: 'Friend' }), fSel)
              ),
              el('div', { className: 'field' }, el('label', { htmlFor: aId, textContent: `Amount (${sym})` }), amtIn),
              el('div', { className: 'field' }, el('label', { htmlFor: nId, textContent: 'Note' }), noteIn)
            ),
            validate() {
              const gid = Number(gSel.value);
              const fid = Number(fSel.value);
              const cents = parseDollarsToCents(amtIn.value, { allowZero: false });
              if (!gid || !fid) return { el: gSel, msg: 'Select a group and friend.' };
              if (!Number.isInteger(cents) || cents <= 0) return { el: amtIn, msg: 'Enter a valid amount.' };
              built = { gid, body: { friend_id: fid, mode: modeSel.value, amount_cents: cents, note: noteIn.value.trim() } };
              return null;
            },
            async execute() {
              const out = await window.LedgerApi.createGroupLoan(built.gid, built.body);
              ctx.state.selectedGroupId = built.gid;
              ctx.state.groupsViewMode = 'detail';
              if (!isBatch && out?.loanRequest?.qr_token) {
                await window.LedgerViews.groups?.openLoanToken?.(out.loanRequest.qr_token, ctx);
              }
              return 'Group QR loan created!';
            },
          };
        }

        if (actionType === 'contribute_goal') {
          const goals = voiceCtx.goals || [];
          const gId = isBatch ? `${idPrefix}-goal-id` : 'vc-goal-id';
          const aId = isBatch ? `${idPrefix}-goal-amt` : 'vc-goal-amt';
          const dtId = isBatch ? `${idPrefix}-goal-date` : 'vc-goal-date';
          const nId = isBatch ? `${idPrefix}-goal-note` : 'vc-goal-note';

          const goalSel = el('select', { id: gId, className: actMissing.has('goal_id') ? 'voice-missing-field' : '' });
          goalSel.appendChild(el('option', { value: '', textContent: 'Select savings goal...' }));
          goals.forEach((g) => goalSel.appendChild(el('option', { value: String(g.id), textContent: g.title })));
          if (act.goal_id) goalSel.value = String(act.goal_id);

          const amtIn = el('input', {
            id: aId,
            type: 'text',
            inputMode: 'decimal',
            value: act.amount_cents ? (act.amount_cents / 100).toFixed(2) : '',
            className: `tabular-nums ${actMissing.has('amount_cents') ? 'voice-missing-field' : ''}`.trim(),
          });
          const dateIn = el('input', { id: dtId, type: 'date', value: act.contributed_date || getTodayDate() });
          const noteIn = el('input', { id: nId, type: 'text', value: act.note || '' });

          let built = null;
          return {
            badgeLabel: 'Goal Deposit',
            submitLabel: 'Confirm & Save',
            getStatus() {
              const req = [];
              const gid = Number(goalSel.value);
              const hasAmt = hasPositiveCents(amtIn.value);
              toggleMissingEl(goalSel, !gid);
              toggleMissingEl(amtIn, !hasAmt);
              if (!gid) req.push('Savings Goal');
              if (!hasAmt) req.push('Amount');
              return { required: req, optional: [] };
            },
            element: el('div', { className: 'form-stack', style: 'gap: 10px;' },
              el('div', { className: 'field' }, el('label', { htmlFor: gId, textContent: 'Savings Goal' }), goalSel),
              el('div', { className: 'grid-2-tight' },
                el('div', { className: 'field' }, el('label', { htmlFor: aId, textContent: `Amount (${sym})` }), amtIn),
                el('div', { className: 'field' }, el('label', { htmlFor: dtId, textContent: 'Date' }), dateIn)
              ),
              el('div', { className: 'field' }, el('label', { htmlFor: nId, textContent: 'Note' }), noteIn)
            ),
            validate() {
              const goalId = Number(goalSel.value);
              const cents = parseDollarsToCents(amtIn.value, { allowZero: false });
              if (!goalId) return { el: goalSel, msg: 'Please choose a goal.' };
              if (!Number.isInteger(cents) || cents <= 0) return { el: amtIn, msg: 'Enter a valid amount.' };
              built = { goalId, body: { amount_cents: cents, contributed_date: dateIn.value || getTodayDate(), note: noteIn.value.trim() } };
              return null;
            },
            async execute() {
              await window.LedgerApi.contributeGoal(built.goalId, built.body);
              return 'Goal contribution added!';
            },
          };
        }

        if (actionType === 'set_budget') {
          const mId = isBatch ? `${idPrefix}-b-month` : 'vc-budget-month';
          const aId = isBatch ? `${idPrefix}-b-amt` : 'vc-budget-amt';
          const monthIn = el('input', { id: mId, type: 'month', value: act.month || (ctx.state?.selectedMonth || getTodayDate().slice(0, 7)) });
          const limitIn = el('input', {
            id: aId,
            type: 'text',
            inputMode: 'decimal',
            value: act.limit_cents !== null && act.limit_cents !== undefined ? (act.limit_cents / 100).toFixed(2) : '',
            placeholder: '0.00',
            className: `tabular-nums ${actMissing.has('limit_cents') ? 'voice-missing-field' : ''}`.trim(),
          });
          let built = null;
          return {
            badgeLabel: 'Monthly Budget',
            submitLabel: 'Confirm & Save',
            getStatus() {
              const ok = hasNonNegCents(limitIn.value);
              toggleMissingEl(limitIn, !ok);
              return { required: ok ? [] : ['Budget Limit'], optional: [] };
            },
            element: el('div', { className: 'form-stack', style: 'gap: 10px;' },
              el('div', { className: 'field' }, el('label', { htmlFor: mId, textContent: 'Month' }), monthIn),
              el('div', { className: 'field' }, el('label', { htmlFor: aId, textContent: `Budget Limit (${sym})` }), limitIn)
            ),
            validate() {
              const cents = parseDollarsToCents(limitIn.value, { allowZero: true });
              if (!Number.isInteger(cents) || cents < 0) return { el: limitIn, msg: 'Enter a valid non-negative budget limit.' };
              built = { month: monthIn.value, limit_cents: cents };
              return null;
            },
            async execute() {
              await window.LedgerApi.setBudget(built);
              ctx.state.selectedMonth = built.month;
              return 'Monthly budget updated via Voice!';
            },
          };
        }

        if (actionType === 'update_expense') {
          const recent = voiceCtx.recentExpenses || [];
          const selId = isBatch ? `${idPrefix}-upd-exp` : 'vc-upd-exp-id';
          const expSel = el('select', { id: selId, className: actMissing.has('expense_id') ? 'voice-missing-field' : '' });
          expSel.appendChild(el('option', { value: '', textContent: recent.length ? 'Select expense to update...' : 'No expenses found' }));
          recent.forEach((ex) => {
            expSel.appendChild(el('option', {
              value: String(ex.id),
              textContent: `${ex.category} · ${formatCents(ex.amount_cents)} · ${ex.expense_date}${ex.note ? ` · ${ex.note}` : ''}`,
            }));
          });
          if (act.expense_id) expSel.value = String(act.expense_id);
          const fields = createExpenseFields(act, actMissing, isBatch ? `${idPrefix}-updex` : 'vc-upd-exp');
          expSel.addEventListener('change', () => {
            const hit = recent.find((ex) => String(ex.id) === expSel.value);
            if (!hit) return;
            fields.amtIn.value = (hit.amount_cents / 100).toFixed(2);
            fields.catSel.value = EXPENSE_CATEGORIES.includes(hit.category) ? hit.category : 'Other';
            fields.dateIn.value = hit.expense_date;
            fields.noteIn.value = hit.note || '';
          });
          let built = null;
          return {
            badgeLabel: 'Update Expense',
            submitLabel: 'Confirm Update',
            getStatus() {
              const req = [];
              const expId = Number(expSel.value);
              const hasAmt = hasPositiveCents(fields.amtIn.value);
              toggleMissingEl(expSel, !expId);
              toggleMissingEl(fields.amtIn, !hasAmt);
              if (!expId) req.push('Target Expense');
              if (!hasAmt) req.push('Amount');
              return { required: req, optional: [] };
            },
            element: el('div', { className: 'form-stack', style: 'gap: 10px;' },
              el('div', { className: 'field' }, el('label', { htmlFor: selId, textContent: 'Target Expense' }), expSel),
              fields.wrap
            ),
            validate() {
              const expId = Number(expSel.value);
              if (!expId) return { el: expSel, msg: 'Please choose an expense to update.' };
              const cents = parseDollarsToCents(fields.amtIn.value, { allowZero: false });
              if (!Number.isInteger(cents) || cents <= 0) return { el: fields.amtIn, msg: 'Enter a valid amount greater than 0.' };
              const matched = recent.find((ex) => ex.id === expId);
              built = {
                expId,
                body: {
                  amount_cents: cents,
                  category: fields.catSel.value,
                  expense_date: fields.dateIn.value || getTodayDate(),
                  note: fields.noteIn.value.trim(),
                  expected_version: matched?.version,
                },
              };
              return null;
            },
            async execute() {
              await window.LedgerApi.updateExpense(built.expId, built.body);
              return 'Expense updated via Voice!';
            },
          };
        }

        if (actionType === 'delete_expense') {
          const recent = voiceCtx.recentExpenses || [];
          const selId = isBatch ? `${idPrefix}-del-exp` : 'vc-del-exp-id';
          const expSel = el('select', { id: selId, className: actMissing.has('expense_id') ? 'voice-missing-field' : '' });
          expSel.appendChild(el('option', { value: '', textContent: recent.length ? 'Select expense to delete...' : 'No expenses found' }));
          recent.forEach((ex) => {
            expSel.appendChild(el('option', {
              value: String(ex.id),
              textContent: `${ex.category} · ${formatCents(ex.amount_cents)} · ${ex.expense_date}${ex.note ? ` · ${ex.note}` : ''}`,
            }));
          });
          if (act.expense_id) expSel.value = String(act.expense_id);
          const previewCard = el('div', { className: 'voice-danger-card' });
          const syncDelPreview = () => {
            const hit = recent.find((ex) => String(ex.id) === expSel.value);
            previewCard.replaceChildren(
              hit
                ? el('strong', { textContent: `${hit.category} - ${formatCents(hit.amount_cents)} (${hit.expense_date}${hit.note ? ` · ${hit.note}` : ''})` })
                : el('span', { textContent: 'Choose an expense above to confirm deletion.' })
            );
          };
          expSel.addEventListener('change', syncDelPreview);
          syncDelPreview();
          let targetId = null;
          return {
            badgeLabel: 'Delete Expense',
            submitLabel: 'Confirm Delete',
            submitClass: 'btn btn-danger',
            getStatus() {
              const ok = Boolean(Number(expSel.value));
              toggleMissingEl(expSel, !ok);
              return { required: ok ? [] : ['Expense to Delete'], optional: [] };
            },
            element: el('div', { className: 'form-stack', style: 'gap: 10px;' },
              el('div', { className: 'field' }, el('label', { htmlFor: selId, textContent: 'Expense to Delete' }), expSel),
              previewCard
            ),
            validate() {
              targetId = Number(expSel.value);
              if (!targetId) return { el: expSel, msg: 'Please choose an expense to delete.' };
              return null;
            },
            async execute() {
              await window.LedgerApi.deleteExpense(targetId);
              return 'Expense deleted via Voice!';
            },
          };
        }

        if (actionType === 'update_loan' || actionType === 'repay_loan' || actionType === 'delete_loan') {
          const loans = voiceCtx.activeLoans || [];
          const selId = isBatch ? `${idPrefix}-loan-sel` : 'vc-loan-sel-id';
          const loanSel = el('select', { id: selId, className: actMissing.has('loan_id') ? 'voice-missing-field' : '' });
          loanSel.appendChild(el('option', { value: '', textContent: loans.length ? 'Select loan...' : 'No loans found' }));
          loans.forEach((l) => {
            const rem = Math.max(0, l.amount_cents - Number(l.repaid_cents || 0));
            loanSel.appendChild(el('option', {
              value: String(l.id),
              textContent: `${l.direction === 'lent' ? 'Lent to' : 'Borrowed from'} ${l.counterparty_name} · ${formatCents(rem)} left`,
            }));
          });
          if (act.loan_id) loanSel.value = String(act.loan_id);

          if (actionType === 'delete_loan') {
            const previewCard = el('div', { className: 'voice-danger-card' });
            const syncP = () => {
              const hit = loans.find((l) => String(l.id) === loanSel.value);
              previewCard.replaceChildren(
                hit
                  ? el('strong', { textContent: `${hit.direction === 'lent' ? 'Lent to' : 'Borrowed from'} ${hit.counterparty_name} (${formatCents(hit.amount_cents)})` })
                  : el('span', { textContent: 'Choose a loan above to delete.' })
              );
            };
            loanSel.addEventListener('change', syncP);
            syncP();
            let lid = null;
            return {
              badgeLabel: 'Delete Loan',
              submitLabel: 'Confirm Delete',
              submitClass: 'btn btn-danger',
              getStatus() {
                const ok = Boolean(Number(loanSel.value));
                toggleMissingEl(loanSel, !ok);
                return { required: ok ? [] : ['Target Loan'], optional: [] };
              },
              element: el('div', { className: 'form-stack', style: 'gap: 10px;' },
                el('div', { className: 'field' }, el('label', { htmlFor: selId, textContent: 'Target Loan' }), loanSel),
                previewCard
              ),
              validate() {
                lid = Number(loanSel.value);
                if (!lid) return { el: loanSel, msg: 'Please choose a loan.' };
                return null;
              },
              async execute() {
                await window.LedgerApi.deleteLoan(lid);
                return 'Loan deleted via Voice!';
              },
            };
          }

          if (actionType === 'repay_loan') {
            const aId = isBatch ? `${idPrefix}-repay-amt` : 'vc-loan-repay-amt';
            const nId = isBatch ? `${idPrefix}-repay-note` : 'vc-loan-repay-note';
            const amtIn = el('input', {
              id: aId,
              type: 'text',
              inputMode: 'decimal',
              value: act.amount_cents ? (act.amount_cents / 100).toFixed(2) : '',
              className: `tabular-nums ${actMissing.has('amount_cents') ? 'voice-missing-field' : ''}`.trim(),
            });
            const noteIn = el('input', { id: nId, type: 'text', value: act.note || '' });
            let built = null;
            return {
              badgeLabel: 'Loan Repayment',
              submitLabel: 'Confirm Repayment',
              getStatus() {
                const req = [];
                const lid = Number(loanSel.value);
                const hasAmt = hasPositiveCents(amtIn.value);
                toggleMissingEl(loanSel, !lid);
                toggleMissingEl(amtIn, !hasAmt);
                if (!lid) req.push('Target Loan');
                if (!hasAmt) req.push('Repayment Amount');
                return { required: req, optional: [] };
              },
              element: el('div', { className: 'form-stack', style: 'gap: 10px;' },
                el('div', { className: 'field' }, el('label', { htmlFor: selId, textContent: 'Target Loan' }), loanSel),
                el('div', { className: 'field' }, el('label', { htmlFor: aId, textContent: `Repayment Amount (${sym})` }), amtIn),
                el('div', { className: 'field' }, el('label', { htmlFor: nId, textContent: 'Note' }), noteIn)
              ),
              validate() {
                const lid = Number(loanSel.value);
                const cents = parseDollarsToCents(amtIn.value, { allowZero: false });
                if (!lid) return { el: loanSel, msg: 'Please choose a loan.' };
                if (!Number.isInteger(cents) || cents <= 0) return { el: amtIn, msg: 'Enter a valid repayment amount.' };
                built = { lid, body: { amount_cents: cents, note: noteIn.value.trim() } };
                return null;
              },
              async execute() {
                await window.LedgerApi.repayLoan(built.lid, built.body);
                return 'Loan repayment logged via Voice!';
              },
            };
          }

          const dId = isBatch ? `${idPrefix}-ul-dir` : 'vc-upd-loan-dir';
          const fId = isBatch ? `${idPrefix}-ul-fr` : 'vc-upd-loan-friend';
          const aId = isBatch ? `${idPrefix}-ul-amt` : 'vc-upd-loan-amt';
          const duId = isBatch ? `${idPrefix}-ul-due` : 'vc-upd-loan-due';
          const nId = isBatch ? `${idPrefix}-ul-note` : 'vc-upd-loan-note';
          const dirSel = el('select', { id: dId }, el('option', { value: 'lent', textContent: 'I Lent' }), el('option', { value: 'borrowed', textContent: 'I Borrowed' }));
          dirSel.value = act.direction === 'borrowed' ? 'borrowed' : 'lent';
          const friendIn = el('input', { id: fId, type: 'text', value: act.counterparty_name || '' });
          const amtIn = el('input', { id: aId, type: 'text', inputMode: 'decimal', value: act.amount_cents ? (act.amount_cents / 100).toFixed(2) : '', className: 'tabular-nums' });
          const dueIn = el('input', { id: duId, type: 'date', value: act.due_date || getTodayDate() });
          const noteIn = el('input', { id: nId, type: 'text', value: act.note || '' });
          loanSel.addEventListener('change', () => {
            const hit = loans.find((l) => String(l.id) === loanSel.value);
            if (!hit) return;
            dirSel.value = hit.direction;
            friendIn.value = hit.counterparty_name;
            amtIn.value = (hit.amount_cents / 100).toFixed(2);
            dueIn.value = hit.due_date;
            noteIn.value = hit.note || '';
          });
          let built = null;
          return {
            badgeLabel: 'Update Loan',
            submitLabel: 'Confirm Update',
            getStatus() {
              const req = [];
              const lid = Number(loanSel.value);
              const hasFriend = Boolean(friendIn.value.trim());
              const hasAmt = hasPositiveCents(amtIn.value);
              toggleMissingEl(loanSel, !lid);
              toggleMissingEl(friendIn, !hasFriend);
              toggleMissingEl(amtIn, !hasAmt);
              if (!lid) req.push('Target Loan');
              if (!hasFriend) req.push("Friend's Name");
              if (!hasAmt) req.push('Amount');
              return { required: req, optional: [] };
            },
            element: el('div', { className: 'form-stack', style: 'gap: 10px;' },
              el('div', { className: 'field' }, el('label', { htmlFor: selId, textContent: 'Target Loan' }), loanSel),
              el('div', { className: 'grid-2-tight' },
                el('div', { className: 'field' }, el('label', { htmlFor: dId, textContent: 'Type' }), dirSel),
                el('div', { className: 'field' }, el('label', { htmlFor: fId, textContent: "Friend's Name" }), friendIn)
              ),
              el('div', { className: 'grid-2-tight' },
                el('div', { className: 'field' }, el('label', { htmlFor: aId, textContent: `Amount (${sym})` }), amtIn),
                el('div', { className: 'field' }, el('label', { htmlFor: duId, textContent: 'Due Date' }), dueIn)
              ),
              el('div', { className: 'field' }, el('label', { htmlFor: nId, textContent: 'Note' }), noteIn)
            ),
            validate() {
              const lid = Number(loanSel.value);
              const cents = parseDollarsToCents(amtIn.value, { allowZero: false });
              if (!lid) return { el: loanSel, msg: 'Please choose a loan.' };
              if (!friendIn.value.trim()) return { el: friendIn, msg: "Enter friend's name." };
              if (!Number.isInteger(cents) || cents <= 0) return { el: amtIn, msg: 'Enter a valid amount.' };
              const matched = loans.find((l) => l.id === lid);
              built = {
                lid,
                body: { direction: dirSel.value, counterparty_name: friendIn.value.trim(), amount_cents: cents, due_date: dueIn.value || getTodayDate(), note: noteIn.value.trim(), expected_version: matched?.version },
              };
              return null;
            },
            async execute() {
              await window.LedgerApi.updateLoan(built.lid, built.body);
              return 'Loan updated via Voice!';
            },
          };
        }

        if (actionType === 'update_goal' || actionType === 'delete_goal') {
          const goals = voiceCtx.goals || [];
          const selId = isBatch ? `${idPrefix}-goal-sel` : 'vc-goal-sel-id';
          const goalSel = el('select', { id: selId, className: actMissing.has('goal_id') ? 'voice-missing-field' : '' });
          goalSel.appendChild(el('option', { value: '', textContent: goals.length ? 'Select goal...' : 'No goals found' }));
          goals.forEach((g) => goalSel.appendChild(el('option', { value: String(g.id), textContent: `${g.title} (${formatCents(g.target_cents)})` })));
          if (act.goal_id) goalSel.value = String(act.goal_id);

          if (actionType === 'delete_goal') {
            const previewCard = el('div', { className: 'voice-danger-card' });
            const syncP = () => {
              const hit = goals.find((g) => String(g.id) === goalSel.value);
              previewCard.replaceChildren(
                hit
                  ? el('strong', { textContent: `${hit.title} (Target: ${formatCents(hit.target_cents)})` })
                  : el('span', { textContent: 'Choose a goal above to delete.' })
              );
            };
            goalSel.addEventListener('change', syncP);
            syncP();
            let gid = null;
            return {
              badgeLabel: 'Delete Goal',
              submitLabel: 'Confirm Delete',
              submitClass: 'btn btn-danger',
              getStatus() {
                const ok = Boolean(Number(goalSel.value));
                toggleMissingEl(goalSel, !ok);
                return { required: ok ? [] : ['Goal to Delete'], optional: [] };
              },
              element: el('div', { className: 'form-stack', style: 'gap: 10px;' },
                el('div', { className: 'field' }, el('label', { htmlFor: selId, textContent: 'Goal to Delete' }), goalSel),
                previewCard
              ),
              validate() {
                gid = Number(goalSel.value);
                if (!gid) return { el: goalSel, msg: 'Please choose a goal.' };
                return null;
              },
              async execute() {
                await window.LedgerApi.deleteGoal(gid);
                return 'Goal deleted via Voice!';
              },
            };
          }

          const tId = isBatch ? `${idPrefix}-ug-title` : 'vc-upd-goal-title';
          const amtId = isBatch ? `${idPrefix}-ug-target` : 'vc-upd-goal-target';
          const titleIn = el('input', { id: tId, type: 'text', value: act.title || '' });
          const targetIn = el('input', { id: amtId, type: 'text', inputMode: 'decimal', value: act.target_cents ? (act.target_cents / 100).toFixed(2) : '', className: 'tabular-nums' });
          goalSel.addEventListener('change', () => {
            const hit = goals.find((g) => String(g.id) === goalSel.value);
            if (!hit) return;
            titleIn.value = hit.title;
            targetIn.value = (hit.target_cents / 100).toFixed(2);
          });
          let built = null;
          return {
            badgeLabel: 'Update Goal',
            submitLabel: 'Confirm Update',
            getStatus() {
              const req = [];
              const gid = Number(goalSel.value);
              const hasTitle = Boolean(titleIn.value.trim());
              const hasTarget = hasPositiveCents(targetIn.value);
              toggleMissingEl(goalSel, !gid);
              toggleMissingEl(titleIn, !hasTitle);
              toggleMissingEl(targetIn, !hasTarget);
              if (!gid) req.push('Target Goal');
              if (!hasTitle) req.push('Goal Title');
              if (!hasTarget) req.push('Target Amount');
              return { required: req, optional: [] };
            },
            element: el('div', { className: 'form-stack', style: 'gap: 10px;' },
              el('div', { className: 'field' }, el('label', { htmlFor: selId, textContent: 'Target Goal' }), goalSel),
              el('div', { className: 'field' }, el('label', { htmlFor: tId, textContent: 'Goal Title' }), titleIn),
              el('div', { className: 'field' }, el('label', { htmlFor: amtId, textContent: `Target Amount (${sym})` }), targetIn)
            ),
            validate() {
              const gid = Number(goalSel.value);
              const cents = parseDollarsToCents(targetIn.value, { allowZero: false });
              if (!gid) return { el: goalSel, msg: 'Please choose a goal.' };
              if (!titleIn.value.trim()) return { el: titleIn, msg: 'Goal title is required.' };
              if (!Number.isInteger(cents) || cents <= 0) return { el: targetIn, msg: 'Enter a valid target amount.' };
              const matched = goals.find((g) => g.id === gid);
              built = { gid, body: { title: titleIn.value.trim(), target_cents: cents, expected_version: matched?.version } };
              return null;
            },
            async execute() {
              await window.LedgerApi.updateGoal(built.gid, built.body);
              return 'Goal updated via Voice!';
            },
          };
        }

        // Default: Personal Expense (One-Time or Recurring)
        const expFields = createExpenseFields(act, actMissing, isBatch ? idPrefix : 'vc-exp', { includeRecurring: !isBatch });
        let built = null;
        return {
          badgeLabel: 'Expense',
          submitLabel: 'Confirm & Save',
          getStatus() {
            const req = [];
            const hasAmt = hasPositiveCents(expFields.amtIn.value);
            toggleMissingEl(expFields.amtIn, !hasAmt);
            if (!hasAmt) req.push('Amount');
            const opt = expFields.isCategoryPending() ? ['Category (verify)'] : [];
            return { required: req, optional: opt };
          },
          element: expFields.wrap,
          validate() {
            expFields.amtIn.classList.remove('voice-missing-field');
            const cents = parseDollarsToCents(expFields.amtIn.value, { allowZero: false });
            if (!Number.isInteger(cents) || cents <= 0) {
              expFields.amtIn.classList.add('voice-missing-field');
              return { el: expFields.amtIn, msg: 'Please enter a valid expense amount greater than 0.' };
            }
            built = {
              amount_cents: cents,
              category: expFields.catSel.value,
              expense_date: expFields.dateIn.value || getTodayDate(),
              note: expFields.noteIn.value.trim(),
              isRecurring: Boolean(expFields.recCheck?.checked),
            };
            return null;
          },
          async execute() {
            if (built.isRecurring) {
              const title = built.note || built.category;
              const recRes = await window.LedgerApi.createRecurring({
                title: title.slice(0, 80),
                amount_cents: built.amount_cents,
                category: built.category,
                day_of_month: Math.min(31, Math.max(1, Number(built.expense_date.slice(8, 10)) || 1)),
              });
              if (recRes?.item?.id) await window.LedgerApi.logRecurring(recRes.item.id, built.expense_date.slice(0, 7));
            } else {
              await window.LedgerApi.createExpense({
                amount_cents: built.amount_cents,
                category: built.category,
                expense_date: built.expense_date,
                note: built.note,
              });
            }
            ctx.state.selectedMonth = built.expense_date.slice(0, 7);
            return built.isRecurring ? 'Recurring bill & expense saved!' : 'Expense added via Voice!';
          },
        };
      };

      const form = el('form', { className: 'form-stack', noValidate: true });
      let getStatusEntries = () => [];

      const syncRemainingBanner = () => {
        const list = getStatusEntries();
        const isMulti = list.length > 1;
        const missingItems = [];
        const optionalNotes = [];

        list.forEach((entry, idx) => {
          const st = entry.ctrl.getStatus ? entry.ctrl.getStatus() : { required: [], optional: [] };
          if (st.required.length > 0) {
            missingItems.push(
              isMulti
                ? `#${idx + 1} ${entry.ctrl.badgeLabel}: ${st.required.join(', ')}`
                : st.required.join(', ')
            );
          }
          if (st.optional.length > 0) {
            optionalNotes.push(
              isMulti
                ? `#${idx + 1} ${entry.ctrl.badgeLabel}: ${st.optional.join(', ')}`
                : st.optional.join(', ')
            );
          }
        });

        if (missingItems.length > 0) {
          hintBanner.className = 'voice-status-banner';
          const chips = el(
            'div',
            { className: 'voice-status-chips' },
            ...missingItems.map((txt) => el('span', { className: 'voice-missing-chip', textContent: txt }))
          );
          const children = [
            el('div', { className: 'voice-status-title', textContent: 'Still needed before confirming:' }),
            chips,
          ];
          if (optionalNotes.length > 0) {
            children.push(el('div', { style: 'font-size: 0.74rem; opacity: 0.9;', textContent: `Optional check: ${optionalNotes.join(' · ')}` }));
          }
          hintBanner.replaceChildren(...children);
        } else {
          hintBanner.className = 'voice-status-banner is-ready';
          hintBanner.replaceChildren(
            el('div', {
              className: 'voice-status-title',
              textContent: optionalNotes.length > 0
                ? `All required fields filled · Optional check: ${optionalNotes.join(' · ')}`
                : 'All required fields filled · Ready to confirm',
            })
          );
        }
      };

      if (parsed.action === 'batch') {
        const multiStack = el('div', { className: 'voice-multi-stack' });
        const entries = [];
        getStatusEntries = () => entries;
        let seqCounter = 0;

        const syncHeaders = () => {
          entries.forEach((ent, i) => {
            ent.badge.textContent = `#${i + 1} · ${ent.ctrl.badgeLabel}`;
            ent.removeBtn.classList.toggle('hidden', entries.length <= 1);
          });
          confirmBtn.textContent = `Confirm & Save All (${entries.length})`;
          syncRemainingBanner();
        };

        const appendBatchCard = (act) => {
          const ctrl = buildActionController(act, `vc-multi-${seqCounter++}`, { isBatch: true });
          const badge = el('span', { className: 'voice-item-badge' });
          const removeBtn = el('button', { type: 'button', className: 'voice-item-remove', textContent: 'Remove' });
          const card = el(
            'div',
            { className: 'voice-item-card' },
            el('div', { className: 'voice-item-head' }, badge, removeBtn),
            ctrl.element
          );
          const entry = { card, badge, removeBtn, ctrl };
          removeBtn.addEventListener('click', () => {
            if (entries.length <= 1) return;
            const pos = entries.indexOf(entry);
            if (pos >= 0) entries.splice(pos, 1);
            card.remove();
            syncHeaders();
          });
          entries.push(entry);
          multiStack.appendChild(card);
        };

        (parsed.actions || []).forEach((act) => appendBatchCard(act));
        syncHeaders();

        const addItemBtn = el('button', {
          type: 'button',
          id: 'voice-add-item-btn',
          className: 'btn btn-secondary btn-sm',
          style: 'align-self: flex-start;',
          textContent: '+ Add another item',
          onClick: () => {
            appendBatchCard({ action: 'create_expense', amount_cents: null, category: 'Other', expense_date: getTodayDate(), note: '' });
            syncHeaders();
            multiStack.scrollTop = multiStack.scrollHeight;
          },
        });

        form.append(
          multiStack,
          addItemBtn,
          el('div', { className: 'modal-actions', style: 'justify-content: space-between;' }, backBtn, confirmBtn)
        );

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          setFormError(errorBox, '');
          for (let i = 0; i < entries.length; i += 1) {
            const errObj = entries[i].ctrl.validate();
            if (errObj) {
              errObj.el?.scrollIntoView?.({ block: 'nearest' });
              errObj.el?.focus?.();
              return setFormError(errorBox, `Item #${i + 1} (${entries[i].ctrl.badgeLabel}): ${errObj.msg}`);
            }
          }
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Saving...';
          try {
            for (const ent of entries) {
              await ent.ctrl.execute();
            }
            closeDialog();
            announce(`Completed ${entries.length} actions via Voice!`, 'success');
            await ctx.refreshAll();
          } catch (err) {
            setFormError(errorBox, err.message || 'Could not complete all actions.');
            confirmBtn.disabled = false;
            syncHeaders();
          }
        });
      } else {
        const singleCtrl = buildActionController(parsed, 'vc', { isBatch: false });
        getStatusEntries = () => [{ ctrl: singleCtrl }];
        if (singleCtrl.submitClass) confirmBtn.className = singleCtrl.submitClass;
        confirmBtn.textContent = singleCtrl.submitLabel || 'Confirm & Save';

        form.append(
          singleCtrl.element,
          el('div', { className: 'modal-actions', style: 'justify-content: space-between;' }, backBtn, confirmBtn)
        );
        syncRemainingBanner();

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          setFormError(errorBox, '');
          const errObj = singleCtrl.validate();
          if (errObj) {
            errObj.el?.focus?.();
            return setFormError(errorBox, errObj.msg);
          }
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Saving...';
          try {
            const msg = await singleCtrl.execute();
            closeDialog();
            announce(msg || 'Saved!', parsed.action?.startsWith('delete_') ? 'info' : 'success');
            await ctx.refreshAll();
          } catch (err) {
            setFormError(errorBox, err.message || 'Could not complete action.');
            confirmBtn.disabled = false;
            confirmBtn.textContent = singleCtrl.submitLabel || 'Confirm & Save';
          }
        });
      }

      const titleLabelMap = {
        batch: `Confirm Actions (${(parsed.actions || []).length})`,
        create_expense: 'Confirm Expense',
        create_shared_expense: 'Confirm Group Split',
        create_group: 'Confirm New Group',
        delete_shared_expense: 'Confirm Delete Group Bill',
        create_loan: 'Confirm Loan',
        create_group_loan: 'Confirm Group QR Loan',
        contribute_goal: 'Confirm Goal Deposit',
        set_budget: 'Confirm Monthly Budget',
        update_expense: 'Confirm Update Expense',
        delete_expense: 'Confirm Delete Expense',
        update_loan: 'Confirm Update Loan',
        repay_loan: 'Confirm Loan Repayment',
        delete_loan: 'Confirm Delete Loan',
        update_goal: 'Confirm Update Goal',
        delete_goal: 'Confirm Delete Goal',
      };
      form.addEventListener('input', syncRemainingBanner);
      form.addEventListener('change', syncRemainingBanner);
      const dlgTitle = document.getElementById('app-dialog-title');
      if (dlgTitle) dlgTitle.textContent = titleLabelMap[parsed.action] || 'Confirm Voice Entry';
      bodyWrap.replaceChildren(errorBox, hintBanner, form);
    }

    renderStep1('');
    openDialog('Voice Assistant', bodyWrap);
  }

  window.LedgerVoice = { open };
})();
