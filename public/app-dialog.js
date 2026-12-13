'use strict';

(() => {
  if (window.AppDialog) return;

  const queue = [];
  let isShowing = false;
  let dialogSequence = 0;

  function enqueue(config) {
    return new Promise(resolve => {
      queue.push({ config, resolve });
      processQueue();
    });
  }

  async function processQueue() {
    if (isShowing) return;
    isShowing = true;
    while (queue.length) {
      const item = queue.shift();
      try {
        item.resolve(await present(item.config));
      } catch (error) {
        console.error('Application dialog failed:', error);
        item.resolve(item.config.kind === 'confirm' ? false : null);
      }
    }
    isShowing = false;
  }

  function present(config) {
    return new Promise(resolve => {
      const id = ++dialogSequence;
      const previousFocus = document.activeElement;
      const previousOverflow = document.body.style.overflow;
      const isPrompt = config.kind === 'prompt';
      const isForm = config.kind === 'form';
      const isConfirm = config.kind === 'confirm';
      const isAlert = config.kind === 'alert';
      const cancelValue = isConfirm ? false : null;
      let finished = false;

      const nativeOverlay = document.createElement('dialog');
      const useTopLayer = typeof nativeOverlay.showModal === 'function';
      const overlay = useTopLayer ? nativeOverlay : document.createElement('div');
      overlay.className = 'app-dialog-overlay';
      const obCompletion = config.layout === 'ob-completion';
      if (obCompletion) overlay.classList.add('app-dialog-ob-completion');
      overlay.dataset.dialogId = String(id);

      const panel = document.createElement('section');
      panel.className = 'app-dialog-card';
      const accessibleDialog = useTopLayer ? overlay : panel;
      accessibleDialog.setAttribute('role', 'dialog');
      accessibleDialog.setAttribute('aria-modal', 'true');
      accessibleDialog.setAttribute('aria-labelledby', 'app-dialog-title-' + id);
      accessibleDialog.setAttribute('aria-describedby', 'app-dialog-message-' + id);
      panel.setAttribute('tabindex', '-1');

      const header = document.createElement('div');
      header.className = 'app-dialog-header';

      const icon = document.createElement('span');
      icon.className = 'app-dialog-icon' + (config.variant === 'danger' ? ' is-danger' : '');
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = (isPrompt || isForm) ? '✎' : isAlert ? 'i' : config.variant === 'danger' ? '!' : '?';

      const heading = document.createElement('div');
      heading.className = 'app-dialog-heading';

      const eyebrow = document.createElement('span');
      eyebrow.className = 'app-dialog-eyebrow';
      eyebrow.textContent = config.eyebrow || ((isPrompt || isForm) ? 'INPUT REQUIRED' : isAlert ? 'NOTICE' : 'CONFIRMATION');

      const title = document.createElement('h2');
      title.id = 'app-dialog-title-' + id;
      title.textContent = config.title || ((isPrompt || isForm) ? 'Enter information' : isAlert ? 'Please note' : config.variant === 'danger' ? 'Confirm this action' : 'Please confirm');

      heading.append(eyebrow, title);
      header.append(icon, heading);

      const closeButton = document.createElement('button');
      closeButton.type = 'button';
      closeButton.className = 'app-dialog-close';
      closeButton.setAttribute('aria-label', 'Close dialog');
      closeButton.title = 'Close';
      closeButton.textContent = '×';
      closeButton.addEventListener('click', () => requestDismiss());
      header.append(closeButton);

      const message = document.createElement('p');
      message.className = 'app-dialog-message';
      message.id = 'app-dialog-message-' + id;
      message.textContent = String(config.message ?? '');

      let summaryBlock = null;
      if (Array.isArray(config.summaryItems) && config.summaryItems.length) {
        summaryBlock = document.createElement('dl');
        summaryBlock.className = 'app-dialog-summary';
        for (const entry of config.summaryItems) {
          if (!entry || !entry.label) continue;
          const cell = document.createElement('div');
          cell.className = 'app-dialog-summary-item' + (entry.fullWidth ? ' is-wide' : '') + (entry.tone ? ' is-' + String(entry.tone) : '');
          const dt = document.createElement('dt');
          dt.textContent = String(entry.label);
          const dd = document.createElement('dd');
          dd.textContent = String(entry.value ?? '—');
          cell.append(dt, dd);
          summaryBlock.append(cell);
        }
      }

      let conflictBlock = null;
      if (config.conflictBanner && Array.isArray(config.conflictBanner.items) && config.conflictBanner.items.length) {
        conflictBlock = document.createElement('div');
        conflictBlock.className = 'app-dialog-conflict';
        conflictBlock.setAttribute('role', 'status');
        const headingEl = document.createElement('strong');
        headingEl.textContent = String(config.conflictBanner.title || 'Authorization conflict detected');
        conflictBlock.append(headingEl);
        for (const line of config.conflictBanner.items) {
          const p = document.createElement('p');
          p.textContent = String(line);
          conflictBlock.append(p);
        }
        if (config.conflictBanner.note) {
          const noteEl = document.createElement('small');
          noteEl.textContent = String(config.conflictBanner.note);
          conflictBlock.append(noteEl);
        }
      }

      const form = document.createElement('form');
      form.className = 'app-dialog-form';
      form.noValidate = true;

      let field = null;
      let errorText = null;
      const fieldControls = [];

      const buildControl = (fieldConfig, fieldId) => {
        let control;
        if (Array.isArray(fieldConfig.selectOptions)) {
          control = document.createElement('select');
          control.className = 'app-dialog-input';
          const blank = document.createElement('option');
          blank.value = '';
          blank.textContent = fieldConfig.placeholder || 'Choose an option';
          control.append(blank);
          for (const optionItem of fieldConfig.selectOptions) {
            const option = document.createElement('option');
            option.value = typeof optionItem === 'string' ? optionItem : String(optionItem.value ?? '');
            option.textContent = typeof optionItem === 'string' ? optionItem : String(optionItem.label ?? optionItem.value ?? '');
            control.append(option);
          }
        } else if ((fieldConfig.inputType || fieldConfig.type) === 'checkbox') {
          control = document.createElement('input');
          control.type = 'checkbox';
          control.className = 'app-dialog-checkbox-input';
          control.checked = Boolean(fieldConfig.defaultChecked);
        } else if ((fieldConfig.inputType || fieldConfig.type) === 'textarea') {
          control = document.createElement('textarea');
          control.rows = fieldConfig.rows || 3;
          control.className = 'app-dialog-input app-dialog-textarea';
        } else {
          control = document.createElement('input');
          const inputType = fieldConfig.inputType || fieldConfig.type || 'text';
          control.type = ['text','number','email','tel','date','time','password'].includes(inputType) ? inputType : 'text';
          control.className = 'app-dialog-input';
          if (inputType === 'time') control.step = '60';
        }
        control.id = fieldId;
        control.name = fieldConfig.name;
        control.autocomplete = 'off';
        control.spellcheck = false;
        if (control.type !== 'checkbox') control.value = String(fieldConfig.defaultValue ?? '');
        if (fieldConfig.placeholder && !Array.isArray(fieldConfig.selectOptions) && control.type !== 'checkbox') control.placeholder = fieldConfig.placeholder;
        if (Number.isInteger(fieldConfig.maxLength)) control.maxLength = fieldConfig.maxLength;
        if (fieldConfig.inputMode) control.inputMode = fieldConfig.inputMode;
        if (fieldConfig.required) control.setAttribute('aria-required', 'true');
        return control;
      };

      if (isPrompt) {
        const fieldWrap = document.createElement('div');
        fieldWrap.className = 'app-dialog-field';
        const label = document.createElement('label');
        label.className = 'app-dialog-label';
        label.textContent = config.label || 'Your response';
        label.htmlFor = 'app-dialog-input-' + id;
        field = buildControl(config, 'app-dialog-input-' + id);
        field.name = 'response';
        const help = document.createElement('span');
        help.className = 'app-dialog-help';
        help.textContent = config.helpText || '';
        errorText = document.createElement('span');
        errorText.className = 'app-dialog-error';
        errorText.setAttribute('role', 'alert');
        errorText.setAttribute('aria-live', 'polite');
        fieldWrap.append(label, field);
        if (config.helpText) fieldWrap.append(help);
        fieldWrap.append(errorText);
        form.append(fieldWrap);
      } else if (isForm) {
        const fieldsWrap = document.createElement('div');
        fieldsWrap.className = 'app-dialog-fields';
        (Array.isArray(config.fields) ? config.fields : []).forEach((fieldConfig, index) => {
          if (!fieldConfig || typeof fieldConfig.name !== 'string' || !fieldConfig.name.trim()) return;
          const fieldWrap = document.createElement('div');
          fieldWrap.className = 'app-dialog-field' + (fieldConfig.fullWidth ? ' app-dialog-field-wide' : '');
          const fieldId = 'app-dialog-input-' + id + '-' + index;
          const control = buildControl(fieldConfig, fieldId);
          const help = document.createElement('span');
          help.className = 'app-dialog-help';
          help.textContent = fieldConfig.helpText || '';
          const fieldError = document.createElement('span');
          fieldError.className = 'app-dialog-error';
          fieldError.setAttribute('role', 'alert');
          fieldError.setAttribute('aria-live', 'polite');
          if (control.type === 'checkbox') {
            const checkLabel = document.createElement('label');
            checkLabel.className = 'app-dialog-checkbox';
            checkLabel.htmlFor = fieldId;
            const text = document.createElement('span');
            text.textContent = fieldConfig.checkboxLabel || fieldConfig.label || fieldConfig.name;
            checkLabel.append(control, text);
            fieldWrap.append(checkLabel);
          } else {
            const label = document.createElement('label');
            label.className = 'app-dialog-label';
            label.textContent = fieldConfig.label || fieldConfig.name;
            label.htmlFor = fieldId;
            fieldWrap.append(label);
            if (obCompletion && control.type === 'time') {
              // Keep the genuine native picker; iOS draws an empty time control
              // without a visible placeholder. The cue never handles clicks.
              const picker = document.createElement('div');
              picker.className = 'app-dialog-time-control';
              const cue = document.createElement('span');
              cue.className = 'app-dialog-time-cue';
              cue.textContent = 'Select time';
              cue.setAttribute('aria-hidden', 'true');
              const syncCue = () => { picker.dataset.empty = String(control.value === ''); };
              control.addEventListener('input', syncCue);
              control.addEventListener('change', syncCue);
              syncCue();
              picker.append(control, cue);
              fieldWrap.append(picker);
            } else {
              fieldWrap.append(control);
            }
          }
          if (fieldConfig.helpText) fieldWrap.append(help);
          fieldWrap.append(fieldError);
          fieldsWrap.append(fieldWrap);
          fieldControls.push({ config: fieldConfig, field: control, error: fieldError });
        });
        form.append(fieldsWrap);
      }
      const footer = document.createElement('div');
      footer.className = 'app-dialog-actions';

      const cancelButton = document.createElement('button');
      cancelButton.type = 'button';
      cancelButton.className = 'app-dialog-button app-dialog-button-secondary';
      cancelButton.textContent = config.cancelText || 'Cancel';
      cancelButton.addEventListener('click', () => requestDismiss());

      const submitButton = document.createElement('button');
      submitButton.type = isPrompt || isForm || isAlert ? 'submit' : 'button';
      submitButton.className = 'app-dialog-button app-dialog-button-primary' + (config.variant === 'danger' ? ' is-danger' : '');
      submitButton.textContent = config.confirmText || ((isPrompt || isForm) ? 'Continue' : isAlert ? 'Got it' : 'Confirm');
      submitButton.addEventListener('click', event => {
        if (isConfirm) {
          event.preventDefault();
          finish(true);
        }
      });

      if (!isAlert) footer.append(cancelButton);
      footer.append(submitButton);
      const discardNotice = document.createElement('div');
      discardNotice.className = 'app-dialog-discard';
      discardNotice.hidden = true;
      discardNotice.setAttribute('role','status');
      const discardCopy = document.createElement('p');
      discardCopy.textContent = 'You have unsaved changes. Discard them or continue editing?';
      const keep = document.createElement('button');
      keep.type = 'button';
      keep.className = 'app-dialog-button app-dialog-button-secondary';
      keep.textContent = 'Keep editing';
      const discard = document.createElement('button');
      discard.type = 'button';
      discard.className = 'app-dialog-button app-dialog-button-primary is-danger';
      discard.textContent = 'Discard changes';
      keep.addEventListener('click', () => { discardNotice.hidden = true; (field || fieldControls[0]?.field || cancelButton).focus(); });
      discard.addEventListener('click', () => finish(cancelValue));
      discardNotice.append(discardCopy, keep, discard);
      form.append(discardNotice, footer);
      const readControlValue = control => control.type === 'checkbox' ? control.checked : control.value;
      const initialValues = [field, ...fieldControls.map(item => item.field)].filter(Boolean).map(control => [control, readControlValue(control)]);
      for (const [control] of initialValues) {
        const clearInvalid = () => {
          control.removeAttribute('aria-invalid');
          if (control === field && errorText) errorText.textContent = '';
          const item = fieldControls.find(entry => entry.field === control);
          if (item) item.error.textContent = '';
        };
        control.addEventListener('input', clearInvalid);
        control.addEventListener('change', clearInvalid);
      }
      function requestDismiss() {
        if (initialValues.some(([control, value]) => readControlValue(control) !== value)) {
          discardNotice.hidden = false;
          keep.focus();
          return;
        }
        finish(cancelValue);
      }

      form.addEventListener('submit', event => {
        event.preventDefault();
        if (isPrompt) {
          const value = field.value;
          if (config.required && !String(value).trim()) {
            errorText.textContent = config.requiredMessage || 'This field is required.';
            field.setAttribute('aria-invalid', 'true');
            field.focus();
            return;
          }
          if (typeof config.validate === 'function') {
            const validation = config.validate(value);
            if (validation !== true && validation !== undefined && validation !== null) {
              errorText.textContent = typeof validation === 'string' ? validation : 'Please check your entry.';
              field.setAttribute('aria-invalid', 'true');
              field.focus();
              return;
            }
          }
          finish(value);
        } else if (isForm) {
          const values = {};
          for (const item of fieldControls) {
            const isCheck = item.field.type === 'checkbox';
            const value = isCheck ? item.field.checked : item.field.value;
            if (item.config.required && (isCheck ? !value : !String(value).trim())) {
              item.error.textContent = item.config.requiredMessage || (isCheck ? 'Please confirm this verification item.' : 'This field is required.');
              item.field.setAttribute('aria-invalid', 'true');
              item.field.focus();
              return;
            }
            if (typeof item.config.validate === 'function') {
              const validation = item.config.validate(value, values);
              if (validation !== true && validation !== undefined && validation !== null) {
                item.error.textContent = typeof validation === 'string' ? validation : 'Please check your entry.';
                item.field.setAttribute('aria-invalid', 'true');
                item.field.focus();
                return;
              }
            }
            values[item.config.name] = value;
          }
          if (typeof config.validate === 'function') {
            const validation = config.validate(values);
            if (validation !== true && validation !== undefined && validation !== null) {
              if (fieldControls[0]) {
                fieldControls[0].error.textContent = typeof validation === 'string' ? validation : 'Please check your entries.';
                fieldControls[0].field.setAttribute('aria-invalid', 'true');
                fieldControls[0].field.focus();
              }
              return;
            }
          }
          finish(values);
        } else if (isAlert) {
          finish(undefined);
        }
      });

      panel.append(header);
      if (obCompletion && isForm) {
        const scrollBody = document.createElement('div');
        scrollBody.className = 'app-dialog-ob-content';
        if (message.textContent) scrollBody.append(message);
        if (conflictBlock) scrollBody.append(conflictBlock);
        if (summaryBlock) scrollBody.append(summaryBlock);
        const fields = form.querySelector('.app-dialog-fields');
        if (fields) scrollBody.append(fields);
        form.prepend(scrollBody);
      } else {
        if (message.textContent) panel.append(message);
        if (conflictBlock) panel.append(conflictBlock);
        if (summaryBlock) panel.append(summaryBlock);
      }
      panel.append(form);
      overlay.append(panel);
      document.body.append(overlay);
      const syncVisualViewport = () => {
        if (!window.visualViewport) return;
        const h = Math.round(window.visualViewport.height);
        if (h > 0) overlay.style.setProperty('--dialog-vh', h + 'px');
        if (obCompletion) overlay.style.setProperty('--dialog-top', Math.round(window.visualViewport.offsetTop) + 'px');
      };
      if (window.visualViewport) {
        syncVisualViewport();
        window.visualViewport.addEventListener('resize', syncVisualViewport);
        if (obCompletion) window.visualViewport.addEventListener('scroll', syncVisualViewport);
      }
      if (useTopLayer) {
        overlay.addEventListener('cancel', event => { event.preventDefault(); requestDismiss(); });
        overlay.showModal();
      }
      document.body.style.overflow = 'hidden';
      document.body.classList.add('app-dialog-open');

      function finish(value) {
        if (finished) return;
        finished = true;
        submitButton.disabled = true;
        if (window.visualViewport) {
          window.visualViewport.removeEventListener('resize', syncVisualViewport);
          if (obCompletion) window.visualViewport.removeEventListener('scroll', syncVisualViewport);
        }
        document.removeEventListener('keydown', onDocumentKeydown, true);
        if (useTopLayer && overlay.open) overlay.close();
        overlay.remove();
        document.body.style.overflow = previousOverflow;
        if (!document.querySelector('.app-dialog-overlay')) document.body.classList.remove('app-dialog-open');
        if (previousFocus && typeof previousFocus.focus === 'function' && document.contains(previousFocus)) {
          previousFocus.focus({ preventScroll: true });
        }
        resolve(value);
      }

      function onDocumentKeydown(event) {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          requestDismiss();
          return;
        }
        if (event.key !== 'Tab') return;
        const focusable = [...panel.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')]
          .filter(element => !element.hidden && !element.closest('[hidden]'));
        if (!focusable.length) {
          event.preventDefault();
          panel.focus();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }

      overlay.addEventListener('pointerdown', event => {
        if (event.target === overlay && !isPrompt && !isForm) requestDismiss();
      });
      document.addEventListener('keydown', onDocumentKeydown, true);

      requestAnimationFrame(() => {
        if (field) {
          field.focus();
          if (typeof field.select === 'function' && !Array.isArray(config.selectOptions)) field.select();
        } else if (fieldControls.length) {
          if (obCompletion) panel.focus({ preventScroll: true });
          else fieldControls[0].field.focus();
        } else {
          (isConfirm ? cancelButton : submitButton).focus();
        }
      });
    });
  }

  window.AppDialog = Object.freeze({
    alert(message, options = {}) {
      return enqueue({ ...options, kind: 'alert', message });
    },
    confirm(message, options = {}) {
      return enqueue({ ...options, kind: 'confirm', message });
    },
    prompt(message, defaultValue = '', options = {}) {
      return enqueue({ ...options, kind: 'prompt', message, defaultValue });
    },
    form(message, fields, options = {}) {
      return enqueue({ ...options, kind: 'form', message, fields });
    }
  });
})();
