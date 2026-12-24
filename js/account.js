// ============================================================
// TAB - pieces shared by the sign-in and profile pages: phone and PIN fields, security questions, form handling.
// Depends on: auth.js, api.js, utils.js, ui.js.
// ============================================================

// (555) 010-0001 while typing. Deleting is left alone so the cursor never jumps.
function phoneField(input) {
  const fmt = () => {
    const d = Auth.normalizePhone(input.value);
    if (d.length > 10) return;
    input.value = d.length <= 3 ? d : d.length <= 6 ? `(${d.slice(0, 3)}) ${d.slice(3)}` : `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  };
  input.addEventListener('input', e => { if (!String(e.inputType || '').startsWith('delete') && input.selectionStart === input.value.length) fmt(); });
  input.addEventListener('change', fmt);
}
const digitsOnly = input => input.addEventListener('input', () => { const v = input.value.replace(/\D/g, ''); if (v !== input.value) input.value = v; });

// "PIN" + "Same PIN again". read() returns the PIN or throws what to fix.
function pinPair(first, second) {
  [first, second].forEach(digitsOnly);
  return () => {
    if (!/^\d{4,6}$/.test(first.value)) throw fieldError(first, 'Choose a PIN of 4 to 6 digits.');
    if (first.value !== second.value) throw fieldError(second, 'The two PINs are not the same. Type the second one again.');
    return first.value;
  };
}

// Two question pickers with their answers, inside `el`. Returns read() -> [{ q, a }, { q, a }].
async function mountQuestions(el) {
  const { data, error } = await Api.pub('questions_list');
  if (error) {
    el.innerHTML = '<p class="err">The security questions did not load. Check your connection.</p><button type="button" class="link">Try again</button>';
    return new Promise(res => el.querySelector('button').addEventListener('click', () => res(mountQuestions(el))));
  }
  el.innerHTML = [['First', 0], ['Second', 1]].map(([word, i]) => `
    <div class="fld"><label for="${el.id}-q${i}">${word} question</label>
      <select class="in" id="${el.id}-q${i}">${data.map((x, n) => `<option value="${escHtml(x.q)}"${n === i ? ' selected' : ''}>${escHtml(x.text)}</option>`).join('')}</select></div>
    <div class="fld"><label for="${el.id}-a${i}">Your answer</label>
      <input class="in" id="${el.id}-a${i}" type="text" maxlength="100" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Capital letters don't matter"></div>`).join('');
  const sel = [0, 1].map(i => $(`${el.id}-q${i}`)), ans = [0, 1].map(i => $(`${el.id}-a${i}`));
  // The same question cannot be picked twice.
  const sync = () => sel.forEach((s, i) => [...s.options].forEach(o => { o.disabled = o.value === sel[1 - i].value; }));
  sel.forEach(s => s.addEventListener('change', sync)); sync();
  return () => sel.map((s, i) => {
    if (ans[i].value.trim().length < 2) throw fieldError(ans[i], 'Answer both questions, so you can get back in if you forget your PIN.');
    return { q: s.value, a: ans[i].value };
  });
}

function fieldError(input, message) { return Object.assign(new Error(message), { input }); }

// Runs `work` on submit: one at a time, button shows it is busy, problems appear in the form's .err line and the field gets focus.
function onSubmit(form, busyLabel, work) {
  const btn = form.querySelector('[type="submit"]'), err = form.querySelector('.err');
  form.addEventListener('input', e => e.target.removeAttribute('aria-invalid'));
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (btn.disabled) return;
    const label = btn.innerHTML;
    err.textContent = ''; btn.disabled = true; btn.textContent = busyLabel;
    try { await work(); } catch (x) {
      if (x instanceof TypeError || x instanceof ReferenceError) console.error(x);
      err.textContent = x.message || 'Something went wrong. Try again.';
      if (x.input) { x.input.setAttribute('aria-invalid', 'true'); x.input.focus(); }
    } finally { btn.disabled = false; if (btn.textContent === busyLabel) btn.innerHTML = label; }
  });
}
// { data, error } -> data, or throws an Error carrying the server's code and message.
function must({ data, error }) {
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return data;
}
