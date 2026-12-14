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
      const voiceCtx = res?.context || { groups: [], goals: [], userId: ctx.user?.id };
      const missing = new Set(parsed.missingFields || []);
      setFormError(errorBox, '');

      const hasMissing = missing.size > 0;
      const hintBanner = hasMissing
        ? el('div', {
            className: 'alert alert-error',
            style: 'background: #FFFBEB; color: #92400E; border-color: #FCD34D;',
            textContent: 'Some details were missing from voice input. Highlighted fields need your input before confirming.',
          })
        : el('div', {
            className: 'sub-tile',
            style: 'padding: 8px 12px; font-size: 0.78rem;',
            textContent: `Heard: "${res.transcript || ''}"`,
          });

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

      const form = el('form', { className: 'form-stack', noValidate: true });

      if (parsed.action === 'create_shared_expense') {
        const groups = voiceCtx.groups || [];
        const groupSelect = el('select', {
          id: 'vc-group',
          className: missing.has('group_id') ? 'voice-missing-field' : '',
        });
        groupSelect.appendChild(el('option', { value: '', textContent: 'Select group...' }));
        groups.forEach((g) => groupSelect.appendChild(el('option', { value: String(g.id), textContent: g.name })));
        if (parsed.group_id) groupSelect.value = String(parsed.group_id);

        const descInput = el('input', {
          id: 'vc-desc',
          type: 'text',
          value: parsed.description || '',
          placeholder: 'e.g. Hostel dinner',
          className: missing.has('description') ? 'voice-missing-field' : '',
        });
        const totalInput = el('input', {
          id: 'vc-total',
          type: 'text',
          inputMode: 'decimal',
          className: `tabular-nums ${missing.has('total_cents') ? 'voice-missing-field' : ''}`.trim(),
          value: parsed.total_cents ? (parsed.total_cents / 100).toFixed(2) : '',
          placeholder: '0.00',
        });
        const dateInput = el('input', { id: 'vc-date', type: 'date', value: parsed.expense_date || getTodayDate() });
        const paidBySelect = el('select', { id: 'vc-paidby' });

        let splitMode = parsed.split_type === 'custom' ? 'custom' : 'equal';
        const eqBtn = el('button', { type: 'button', className: `tab-btn ${splitMode === 'equal' ? 'active' : ''}`, textContent: 'Equal Split' });
        const cuBtn = el('button', { type: 'button', className: `tab-btn ${splitMode === 'custom' ? 'active' : ''}`, textContent: 'Custom Splits' });
        const splitBox = el('div', { className: 'form-stack', style: 'gap: 6px;' });
        const remBadge = el('span', { className: 'badge badge-neutral tabular-nums', style: 'align-self: flex-start;' });

        const prefillMap = new Map((parsed.splits || []).map((s) => [Number(s.user_id), Number(s.share_cents || 0)]));
        const preParticipants = new Set((parsed.participant_ids || []).map(Number));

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
          if (members.some((m) => m.id === Number(parsed.paid_by))) {
            paidBySelect.value = String(parsed.paid_by);
          }

          if (members.length === 0) {
            splitBox.replaceChildren(el('p', { className: 'muted', style: 'margin: 0; font-size: 0.78rem;', textContent: 'Choose a group to assign splits.' }));
            remBadge.classList.add('hidden');
            return;
          }

          splitBox.replaceChildren(
            ...members.map((m) => {
              if (splitMode === 'equal') {
                const checked = preParticipants.size === 0 || preParticipants.has(m.id);
                return el(
                  'label',
                  { className: 'sub-tile', style: 'padding: 8px 10px; cursor: pointer;' },
                  el('span', { style: 'font-size: 0.85rem; font-weight: 600;', textContent: m.id === voiceCtx.userId ? `${m.name} (You)` : m.name }),
                  el('input', { type: 'checkbox', className: 'vc-eq-check', value: String(m.id), checked })
                );
              }
              const pre = prefillMap.get(m.id);
              const amtInp = el('input', {
                type: 'text',
                inputMode: 'decimal',
                className: `tabular-nums vc-custom-amt ${missing.has('splits') && !pre ? 'voice-missing-field' : ''}`.trim(),
                dataset: { userId: String(m.id) },
                placeholder: '0.00',
                value: pre > 0 ? (pre / 100).toFixed(2) : '',
                style: 'width: 110px;',
              });
              amtInp.addEventListener('input', updateCustomSummary);
              return el(
                'div',
                { className: 'sub-tile', style: 'padding: 6px 10px;' },
                el('span', { style: 'font-size: 0.85rem; font-weight: 600;', textContent: m.id === voiceCtx.userId ? `${m.name} (You)` : m.name }),
                amtInp
              );
            })
          );
          updateCustomSummary();
        };

        eqBtn.addEventListener('click', () => {
          splitMode = 'equal';
          eqBtn.classList.add('active');
          cuBtn.classList.remove('active');
          renderMembersUi();
        });
        cuBtn.addEventListener('click', () => {
          splitMode = 'custom';
          cuBtn.classList.add('active');
          eqBtn.classList.remove('active');
          renderMembersUi();
        });
        groupSelect.addEventListener('change', renderMembersUi);
        totalInput.addEventListener('input', updateCustomSummary);
        renderMembersUi();

        form.append(
          el('div', { className: 'field' }, el('label', { htmlFor: 'vc-group', textContent: 'Group' }), groupSelect),
          el('div', { className: 'field' }, el('label', { htmlFor: 'vc-desc', textContent: 'Description' }), descInput),
          el('div', { className: 'grid-2-tight' },
            el('div', { className: 'field' }, el('label', { htmlFor: 'vc-total', textContent: `Total (${sym})` }), totalInput),
            el('div', { className: 'field' }, el('label', { htmlFor: 'vc-date', textContent: 'Date' }), dateInput)
          ),
          el('div', { className: 'field' }, el('label', { htmlFor: 'vc-paidby', textContent: 'Paid By' }), paidBySelect),
          el('div', { className: 'tab-row' }, eqBtn, cuBtn),
          remBadge,
          splitBox,
          el('div', { className: 'modal-actions', style: 'justify-content: space-between;' }, backBtn, confirmBtn)
        );

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          setFormError(errorBox, '');
          const gid = Number(groupSelect.value);
          const desc = descInput.value.trim();
          const tot = parseDollarsToCents(totalInput.value, { allowZero: false });
          if (!gid) return setFormError(errorBox, 'Please choose a group.');
          if (!desc) return setFormError(errorBox, 'Please enter a bill description.');
          if (!Number.isInteger(tot) || tot <= 0) return setFormError(errorBox, 'Please enter a valid total amount.');

          const payload = {
            description: desc,
            total_cents: tot,
            paid_by: Number(paidBySelect.value),
            split_type: splitMode,
            expense_date: dateInput.value || getTodayDate(),
          };

          if (splitMode === 'equal') {
            const pIds = Array.from(splitBox.querySelectorAll('.vc-eq-check:checked')).map((c) => Number(c.value));
            if (pIds.length === 0) return setFormError(errorBox, 'Select at least one member to split with.');
            payload.participant_ids = pIds;
          } else {
            const splits = Array.from(splitBox.querySelectorAll('.vc-custom-amt')).map((inp) => ({
              user_id: Number(inp.dataset.userId),
              share_cents: parseDollarsToCents(inp.value || '0', { allowZero: true }) || 0,
            }));
            const sum = splits.reduce((acc, s) => acc + s.share_cents, 0);
            if (sum !== tot) {
              return setFormError(errorBox, `Custom splits (${formatCents(sum)}) must add up to ${formatCents(tot)}.`);
            }
            payload.splits = splits;
          }

          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Saving...';
          try {
            await window.LedgerApi.createSharedExpense(gid, payload);
            ctx.state.selectedGroupId = gid;
            ctx.state.groupsViewMode = 'detail';
            closeDialog();
            announce(`Added group bill "${desc}"`, 'success');
            await ctx.refreshAll();
          } catch (err) {
            setFormError(errorBox, err.message || 'Could not create group bill.');
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Confirm & Save';
          }
        });
      } else if (parsed.action === 'create_loan') {
        const dirSelect = el('select', { id: 'vc-loan-dir' },
          el('option', { value: 'lent', textContent: 'I Lent (Friend owes me)' }),
          el('option', { value: 'borrowed', textContent: 'I Borrowed (I owe friend)' })
        );
        dirSelect.value = parsed.direction || 'lent';
        const friendIn = el('input', {
          id: 'vc-loan-friend',
          type: 'text',
          value: parsed.counterparty_name || '',
          placeholder: 'Friend name',
          className: missing.has('counterparty_name') ? 'voice-missing-field' : '',
        });
        const amtIn = el('input', {
          id: 'vc-loan-amt',
          type: 'text',
          inputMode: 'decimal',
          value: parsed.amount_cents ? (parsed.amount_cents / 100).toFixed(2) : '',
          placeholder: '0.00',
          className: `tabular-nums ${missing.has('amount_cents') ? 'voice-missing-field' : ''}`.trim(),
        });
        const dueIn = el('input', {
          id: 'vc-loan-due',
          type: 'date',
          value: parsed.due_date || getTodayDate(),
          className: missing.has('due_date') ? 'voice-missing-field' : '',
        });
        const noteIn = el('input', { id: 'vc-loan-note', type: 'text', value: parsed.note || '', placeholder: 'Optional note' });

        form.append(
          el('div', { className: 'field' }, el('label', { htmlFor: 'vc-loan-dir', textContent: 'Direction' }), dirSelect),
          el('div', { className: 'field' }, el('label', { htmlFor: 'vc-loan-friend', textContent: 'Friend Name' }), friendIn),
          el('div', { className: 'grid-2-tight' },
            el('div', { className: 'field' }, el('label', { htmlFor: 'vc-loan-amt', textContent: `Amount (${sym})` }), amtIn),
            el('div', { className: 'field' }, el('label', { htmlFor: 'vc-loan-due', textContent: 'Due Date' }), dueIn)
          ),
          el('div', { className: 'field' }, el('label', { htmlFor: 'vc-loan-note', textContent: 'Note' }), noteIn),
          el('div', { className: 'modal-actions', style: 'justify-content: space-between;' }, backBtn, confirmBtn)
        );

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          setFormError(errorBox, '');
          const cents = parseDollarsToCents(amtIn.value, { allowZero: false });
          if (!friendIn.value.trim()) return setFormError(errorBox, 'Friend name is required.');
          if (!Number.isInteger(cents) || cents <= 0) return setFormError(errorBox, 'Enter a valid amount.');
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Saving...';
          try {
            await window.LedgerApi.createLoan({
              direction: dirSelect.value,
              counterparty_name: friendIn.value.trim(),
              amount_cents: cents,
              due_date: dueIn.value || getTodayDate(),
              note: noteIn.value.trim(),
            });
            closeDialog();
            announce('Loan logged via Voice!', 'success');
            await ctx.refreshAll();
          } catch (err) {
            setFormError(errorBox, err.message || 'Could not log loan.');
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Confirm & Save';
          }
        });
      } else if (parsed.action === 'create_group_loan') {
        const groups = voiceCtx.groups || [];
        const gSel = el('select', { id: 'vc-gl-group', className: missing.has('group_id') ? 'voice-missing-field' : '' });
        gSel.appendChild(el('option', { value: '', textContent: 'Select group...' }));
        groups.forEach((g) => gSel.appendChild(el('option', { value: String(g.id), textContent: g.name })));
        if (parsed.group_id) gSel.value = String(parsed.group_id);

        const modeSel = el('select', { id: 'vc-gl-mode' },
          el('option', { value: 'borrow', textContent: 'I Borrowed' }),
          el('option', { value: 'lend', textContent: 'I Lent' })
        );
        modeSel.value = parsed.mode || 'borrow';
        const fSel = el('select', { id: 'vc-gl-friend', className: missing.has('friend_id') ? 'voice-missing-field' : '' });
        const fillFriends = () => {
          const g = groups.find((x) => Number(x.id) === Number(gSel.value));
          const others = g ? g.members.filter((m) => m.id !== voiceCtx.userId) : [];
          fSel.replaceChildren(
            el('option', { value: '', textContent: 'Select friend...' }),
            ...others.map((m) => el('option', { value: String(m.id), textContent: m.name }))
          );
          if (parsed.friend_id && others.some((m) => m.id === Number(parsed.friend_id))) {
            fSel.value = String(parsed.friend_id);
          }
        };
        gSel.addEventListener('change', fillFriends);
        fillFriends();

        const amtIn = el('input', {
          id: 'vc-gl-amt',
          type: 'text',
          inputMode: 'decimal',
          value: parsed.amount_cents ? (parsed.amount_cents / 100).toFixed(2) : '',
          className: `tabular-nums ${missing.has('amount_cents') ? 'voice-missing-field' : ''}`.trim(),
        });
        const noteIn = el('input', { id: 'vc-gl-note', type: 'text', value: parsed.note || '', placeholder: 'Optional note' });
        confirmBtn.textContent = 'Create QR Request';

        form.append(
          el('div', { className: 'field' }, el('label', { htmlFor: 'vc-gl-group', textContent: 'Group' }), gSel),
          el('div', { className: 'grid-2-tight' },
            el('div', { className: 'field' }, el('label', { htmlFor: 'vc-gl-mode', textContent: 'Direction' }), modeSel),
            el('div', { className: 'field' }, el('label', { htmlFor: 'vc-gl-friend', textContent: 'Friend' }), fSel)
          ),
          el('div', { className: 'field' }, el('label', { htmlFor: 'vc-gl-amt', textContent: `Amount (${sym})` }), amtIn),
          el('div', { className: 'field' }, el('label', { htmlFor: 'vc-gl-note', textContent: 'Note' }), noteIn),
          el('div', { className: 'modal-actions', style: 'justify-content: space-between;' }, backBtn, confirmBtn)
        );

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          setFormError(errorBox, '');
          const gid = Number(gSel.value);
          const fid = Number(fSel.value);
          const cents = parseDollarsToCents(amtIn.value, { allowZero: false });
          if (!gid || !fid) return setFormError(errorBox, 'Select a group and friend.');
          if (!Number.isInteger(cents) || cents <= 0) return setFormError(errorBox, 'Enter a valid amount.');
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Creating...';
          try {
            const out = await window.LedgerApi.createGroupLoan(gid, {
              friend_id: fid,
              mode: modeSel.value,
              amount_cents: cents,
              note: noteIn.value.trim(),
            });
            ctx.state.selectedGroupId = gid;
            ctx.state.groupsViewMode = 'detail';
            closeDialog();
            await ctx.refreshAll();
            if (out?.loanRequest?.qr_token) {
              await window.LedgerViews.groups?.openLoanToken?.(out.loanRequest.qr_token, ctx);
            }
          } catch (err) {
            setFormError(errorBox, err.message || 'Could not create QR loan.');
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Create QR Request';
          }
        });
      } else if (parsed.action === 'contribute_goal') {
        const goals = voiceCtx.goals || [];
        const goalSel = el('select', { id: 'vc-goal-id', className: missing.has('goal_id') ? 'voice-missing-field' : '' });
        goalSel.appendChild(el('option', { value: '', textContent: 'Select savings goal...' }));
        goals.forEach((g) => goalSel.appendChild(el('option', { value: String(g.id), textContent: g.title })));
        if (parsed.goal_id) goalSel.value = String(parsed.goal_id);

        const amtIn = el('input', {
          id: 'vc-goal-amt',
          type: 'text',
          inputMode: 'decimal',
          value: parsed.amount_cents ? (parsed.amount_cents / 100).toFixed(2) : '',
          className: `tabular-nums ${missing.has('amount_cents') ? 'voice-missing-field' : ''}`.trim(),
        });
        const dateIn = el('input', { id: 'vc-goal-date', type: 'date', value: parsed.contributed_date || getTodayDate() });
        const noteIn = el('input', { id: 'vc-goal-note', type: 'text', value: parsed.note || '' });

        form.append(
          el('div', { className: 'field' }, el('label', { htmlFor: 'vc-goal-id', textContent: 'Savings Goal' }), goalSel),
          el('div', { className: 'grid-2-tight' },
            el('div', { className: 'field' }, el('label', { htmlFor: 'vc-goal-amt', textContent: `Amount (${sym})` }), amtIn),
            el('div', { className: 'field' }, el('label', { htmlFor: 'vc-goal-date', textContent: 'Date' }), dateIn)
          ),
          el('div', { className: 'field' }, el('label', { htmlFor: 'vc-goal-note', textContent: 'Note' }), noteIn),
          el('div', { className: 'modal-actions', style: 'justify-content: space-between;' }, backBtn, confirmBtn)
        );

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          setFormError(errorBox, '');
          const goalId = Number(goalSel.value);
          const cents = parseDollarsToCents(amtIn.value, { allowZero: false });
          if (!goalId) return setFormError(errorBox, 'Please choose a goal.');
          if (!Number.isInteger(cents) || cents <= 0) return setFormError(errorBox, 'Enter a valid amount.');
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Saving...';
          try {
            await window.LedgerApi.contributeGoal(goalId, {
              amount_cents: cents,
              contributed_date: dateIn.value || getTodayDate(),
              note: noteIn.value.trim(),
            });
            closeDialog();
            announce('Goal contribution added!', 'success');
            await ctx.refreshAll();
          } catch (err) {
            setFormError(errorBox, err.message || 'Could not add contribution.');
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Confirm & Save';
          }
        });
      } else {
        // Default: Personal Expense (One-Time or Recurring)
        const amtIn = el('input', {
          id: 'vc-exp-amt',
          type: 'text',
          inputMode: 'decimal',
          value: parsed.amount_cents ? (parsed.amount_cents / 100).toFixed(2) : '',
          placeholder: '0.00',
          className: `tabular-nums ${missing.has('amount_cents') ? 'voice-missing-field' : ''}`.trim(),
        });
        const catSel = el('select', { id: 'vc-exp-cat' });
        EXPENSE_CATEGORIES.forEach((c) => catSel.appendChild(el('option', { value: c, textContent: c })));
        catSel.value = EXPENSE_CATEGORIES.includes(parsed.category) ? parsed.category : 'Other';
        const dateIn = el('input', { id: 'vc-exp-date', type: 'date', value: parsed.expense_date || getTodayDate() });
        const noteIn = el('input', { id: 'vc-exp-note', type: 'text', value: parsed.note || '', placeholder: 'Expense note' });
        const recCheck = el('input', { id: 'vc-exp-rec', type: 'checkbox', checked: Boolean(parsed.is_recurring) });

        form.append(
          el('div', { className: 'field' }, el('label', { htmlFor: 'vc-exp-amt', textContent: `Amount (${sym})` }), amtIn),
          el('div', { className: 'grid-2-tight' },
            el('div', { className: 'field' }, el('label', { htmlFor: 'vc-exp-cat', textContent: 'Category' }), catSel),
            el('div', { className: 'field' }, el('label', { htmlFor: 'vc-exp-date', textContent: 'Date' }), dateIn)
          ),
          el('div', { className: 'field' }, el('label', { htmlFor: 'vc-exp-note', textContent: 'Note' }), noteIn),
          el('label', { className: 'sub-tile', style: 'padding: 8px 10px; cursor: pointer;' },
            el('span', { style: 'font-size: 0.8125rem; font-weight: 600;', textContent: 'Also save as monthly recurring bill' }),
            recCheck
          ),
          el('div', { className: 'modal-actions', style: 'justify-content: space-between;' }, backBtn, confirmBtn)
        );

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          setFormError(errorBox, '');
          const cents = parseDollarsToCents(amtIn.value, { allowZero: false });
          if (!Number.isInteger(cents) || cents <= 0) return setFormError(errorBox, 'Please enter a valid amount greater than 0.');
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Saving...';
          try {
            const dStr = dateIn.value || getTodayDate();
            if (recCheck.checked) {
              const title = noteIn.value.trim() || catSel.value;
              const recRes = await window.LedgerApi.createRecurring({
                title: title.slice(0, 80),
                amount_cents: cents,
                category: catSel.value,
                day_of_month: Math.min(31, Math.max(1, Number(dStr.slice(8, 10)) || 1)),
              });
              if (recRes?.item?.id) {
                await window.LedgerApi.logRecurring(recRes.item.id, dStr.slice(0, 7));
              }
            } else {
              await window.LedgerApi.createExpense({
                amount_cents: cents,
                category: catSel.value,
                expense_date: dStr,
                note: noteIn.value.trim(),
              });
            }
            ctx.state.selectedMonth = dStr.slice(0, 7);
            closeDialog();
            announce(recCheck.checked ? 'Recurring bill & expense saved!' : 'Expense added via Voice!', 'success');
            await ctx.refreshAll();
          } catch (err) {
            setFormError(errorBox, err.message || 'Could not save expense.');
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Confirm & Save';
          }
        });
      }

      const titleLabelMap = {
        create_expense: 'Confirm Expense',
        create_shared_expense: 'Confirm Group Split',
        create_loan: 'Confirm Loan / IOU',
        create_group_loan: 'Confirm Group QR Loan',
        contribute_goal: 'Confirm Goal Deposit',
      };
      const dlgTitle = document.getElementById('app-dialog-title');
      if (dlgTitle) dlgTitle.textContent = titleLabelMap[parsed.action] || 'Confirm Voice Entry';
      bodyWrap.replaceChildren(errorBox, hintBanner, form);
    }

    renderStep1('');
    openDialog('Voice Assistant', bodyWrap);
  }

  window.LedgerVoice = { open };
})();
