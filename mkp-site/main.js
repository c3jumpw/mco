/* mambaykanu.com: navigation and contact form */
(function () {
  'use strict';

  // ---- Footer year ----
  var yearEl = document.getElementById('year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  // ---- Mobile navigation ----
  var toggle = document.querySelector('.nav-toggle');
  var nav = document.getElementById('primary-nav');

  if (toggle && nav) {
    toggle.addEventListener('click', function () {
      var open = nav.classList.toggle('is-open');
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    });

    nav.addEventListener('click', function (e) {
      if (e.target.tagName === 'A') {
        nav.classList.remove('is-open');
        toggle.setAttribute('aria-expanded', 'false');
        toggle.setAttribute('aria-label', 'Open menu');
      }
    });
  }

  // ---- Contact form ----
  var form = document.getElementById('contact-form');
  if (!form) return;

  var submitBtn = document.getElementById('cf-submit');
  var statusEl = document.getElementById('cf-status');
  var FALLBACK = 'contact@mambaykanu.com';
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  // Project pages link here as /?project=dayforge#contact, so the form opens
  // already pointed at the thing the visitor was just reading about.
  //
  // The dropdown itself is the only list. Each option carries data-project
  // with its slug, so a new project needs one <option> in index.html and
  // nothing here. There is deliberately no slug-to-label map to forget.
  var DEMO_SUFFIX = /,\s*request a demo\s*$/i;

  function optionForSlug(select, slug) {
    if (!slug) return null;
    return select.querySelector('option[data-project="' + String(slug).replace(/"/g, '') + '"]');
  }

  (function prefillInterest() {
    var select = form.elements.interest;
    if (!select) return;

    var params = new URLSearchParams(window.location.search);
    var slug = params.get('project');
    var intent = params.get('intent');
    var option = optionForSlug(select, slug);

    if (intent === 'partner') {
      var partnering = select.querySelector('option[data-project="mk-investments"]');
      if (partnering) select.value = partnering.value;

      if (option) {
        var msg = form.elements.message;
        // The value is the canonical name; the label is display copy and may
        // read as a phrase ("A project in MK Labs") that will not fit a sentence.
        var name = option.value.replace(DEMO_SUFFIX, '').trim();
        if (msg && !msg.value) {
          msg.value = 'I am interested in partnering on ' + name + '. ';
        }
      }
      return;
    }

    if (option) select.value = option.value;
  })();

  function setStatus(tone, html) {
    if (!statusEl) return;
    if (!tone) {
      statusEl.hidden = true;
      statusEl.removeAttribute('data-tone');
      statusEl.innerHTML = '';
      return;
    }
    statusEl.hidden = false;
    statusEl.setAttribute('data-tone', tone);
    statusEl.innerHTML = html;
  }

  function showFieldError(name, message) {
    var input = form.elements[name];
    var slot = form.querySelector('[data-error-for="' + name + '"]');
    if (input) input.setAttribute('aria-invalid', 'true');
    if (slot) {
      slot.textContent = message;
      slot.hidden = false;
    }
  }

  function clearFieldErrors() {
    form.querySelectorAll('[data-error-for]').forEach(function (slot) {
      slot.hidden = true;
      slot.textContent = '';
    });
    form.querySelectorAll('[aria-invalid]').forEach(function (el) {
      el.removeAttribute('aria-invalid');
    });
  }

  // Clear a field's error as soon as the person starts fixing it.
  form.addEventListener('input', function (e) {
    var name = e.target.name;
    if (!name) return;
    var slot = form.querySelector('[data-error-for="' + name + '"]');
    if (slot && !slot.hidden) {
      slot.hidden = true;
      slot.textContent = '';
      e.target.removeAttribute('aria-invalid');
    }
  });

  function validate(data) {
    var errors = [];
    if (!data.name) {
      errors.push(['name', 'Enter your name.']);
    }
    if (!data.email) {
      errors.push(['email', 'Enter your email address.']);
    } else if (!EMAIL_RE.test(data.email)) {
      errors.push(['email', 'That email address looks incomplete. Check for a typo.']);
    }
    if (!data.message) {
      errors.push(['message', 'Tell us a little about your company.']);
    } else if (data.message.length < 10) {
      errors.push(['message', 'Add a bit more detail so we can route your note.']);
    }
    return errors;
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    clearFieldErrors();
    setStatus(null);

    var data = {
      name: form.elements.name.value.trim(),
      email: form.elements.email.value.trim(),
      company: form.elements.company.value.trim(),
      interest: form.elements.interest ? form.elements.interest.value : '',
      message: form.elements.message.value.trim(),
      website: form.elements.website.value.trim() // honeypot
    };

    var errors = validate(data);
    if (errors.length) {
      errors.forEach(function (pair) { showFieldError(pair[0], pair[1]); });
      var firstField = form.elements[errors[0][0]];
      if (firstField) firstField.focus();
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending…';

    fetch('/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; })
          .then(function (body) { return { status: res.status, body: body }; });
      })
      .then(function (r) {
        if (r.status === 200) {
          form.reset();
          setStatus('ok', 'Got it. I will be in touch shortly.');
          return;
        }

        if (r.status === 400 && r.body && r.body.field) {
          showFieldError(r.body.field, r.body.error || 'Check this field and try again.');
          setStatus('error', 'Fix the highlighted field and send again.');
          return;
        }

        if (r.status === 429) {
          setStatus('error', 'That’s a few messages in quick succession. Wait a minute and try again, or email me at <a href="mailto:' + FALLBACK + '">' + FALLBACK + '</a>.');
          return;
        }

        if (r.status === 503) {
          setStatus('error', 'Email delivery isn’t switched on for this site yet. Reach me directly at <a href="mailto:' + FALLBACK + '">' + FALLBACK + '</a>.');
          return;
        }

        setStatus('error', 'The message didn’t go through. Try again, or email me at <a href="mailto:' + FALLBACK + '">' + FALLBACK + '</a>.');
      })
      .catch(function () {
        setStatus('error', 'Could not reach the server. Check your connection and try again, or email me at <a href="mailto:' + FALLBACK + '">' + FALLBACK + '</a>.');
      })
      .then(function () {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Send message';
      });
  });

  // ---- The Anvil signup ----
  var subForm = document.getElementById('subscribe-form');
  if (!subForm) return;

  var subBtn = document.getElementById('sub-submit');
  var subStatus = document.getElementById('sub-status');
  var subInput = subForm.elements.email;

  function setSubStatus(tone, html) {
    if (!subStatus) return;
    if (!tone) {
      subStatus.hidden = true;
      subStatus.removeAttribute('data-tone');
      subStatus.innerHTML = '';
      return;
    }
    subStatus.hidden = false;
    subStatus.setAttribute('data-tone', tone);
    subStatus.innerHTML = html;
  }

  subInput.addEventListener('input', function () {
    subInput.removeAttribute('aria-invalid');
  });

  subForm.addEventListener('submit', function (e) {
    e.preventDefault();
    setSubStatus(null);

    var email = subInput.value.trim();
    if (!email || !EMAIL_RE.test(email)) {
      subInput.setAttribute('aria-invalid', 'true');
      subInput.focus();
      setSubStatus('error', 'Enter a valid email address and try again.');
      return;
    }

    subBtn.disabled = true;
    subBtn.textContent = 'Joining\u2026';

    fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email })
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; })
          .then(function (b) { return { status: res.status, body: b }; });
      })
      .then(function (r) {
        if (r.status === 200) {
          subForm.reset();
          setSubStatus('ok', 'You are on the list. The next one will land in your inbox.');
          return;
        }
        if (r.status === 400) {
          subInput.setAttribute('aria-invalid', 'true');
          setSubStatus('error', (r.body && r.body.error) || 'Check that address and try again.');
          return;
        }
        if (r.status === 429) {
          setSubStatus('error', 'That is a few attempts in quick succession. Wait a minute and try again.');
          return;
        }
        if (r.status === 503) {
          setSubStatus('error', 'Signups are not switched on yet. Email <a href="mailto:' + FALLBACK + '">' + FALLBACK + '</a> and I will add you by hand.');
          return;
        }
        setSubStatus('error', 'That did not go through. Try again, or email <a href="mailto:' + FALLBACK + '">' + FALLBACK + '</a>.');
      })
      .catch(function () {
        setSubStatus('error', 'Could not reach the server. Check your connection and try again.');
      })
      .then(function () {
        subBtn.disabled = false;
        subBtn.textContent = 'Join The Anvil';
      });
  });
})();

/* Expandable screenshots: click or press a capture to see it full size. */
(function () {
  'use strict';

  var frames = document.querySelectorAll('.shot-frame');
  if (!frames.length || !document.body) return;

  var overlay = null, bigImg = null, capEl = null, closeBtn = null, opener = null;

  function build() {
    overlay = document.createElement('div');
    overlay.className = 'lb';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Expanded image');
    overlay.hidden = true;

    closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'lb-close';
    closeBtn.setAttribute('aria-label', 'Close image');
    closeBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"'
      + ' stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

    var fig = document.createElement('figure');
    fig.className = 'lb-fig';
    bigImg = document.createElement('img');
    bigImg.alt = '';
    capEl = document.createElement('figcaption');
    capEl.className = 'lb-cap';
    fig.appendChild(bigImg);
    fig.appendChild(capEl);

    overlay.appendChild(closeBtn);
    overlay.appendChild(fig);
    document.body.appendChild(overlay);

    overlay.addEventListener('click', function (e) {
      // only the backdrop closes, not the picture itself
      if (e.target === overlay || e.target === fig) close();
    });
    closeBtn.addEventListener('click', close);
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      close();
    } else if (e.key === 'Tab') {
      // the close button is the only thing to reach while this is open
      e.preventDefault();
      closeBtn.focus();
    }
  }

  function open(frame) {
    if (!overlay) build();
    var img = frame.querySelector('img');
    if (!img) return;

    opener = frame;
    bigImg.src = img.getAttribute('data-full') || img.currentSrc || img.src;
    bigImg.alt = img.alt || '';

    var figure = frame.closest ? frame.closest('figure') : null;
    var cap = figure && figure.querySelector('.shot-cap');
    capEl.textContent = cap ? cap.textContent.trim() : (img.alt || '');
    capEl.hidden = !capEl.textContent;

    overlay.hidden = false;
    document.documentElement.classList.add('lb-open');
    document.addEventListener('keydown', onKey);
    closeBtn.focus();
  }

  function close() {
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    bigImg.removeAttribute('src');
    document.documentElement.classList.remove('lb-open');
    document.removeEventListener('keydown', onKey);
    if (opener && opener.focus) opener.focus();
    opener = null;
  }

  Array.prototype.forEach.call(frames, function (frame) {
    var img = frame.querySelector('img');
    if (!img) return;
    frame.classList.add('is-zoomable');
    frame.setAttribute('role', 'button');
    frame.setAttribute('tabindex', '0');
    frame.setAttribute('aria-label', 'Expand image' + (img.alt ? ': ' + img.alt : ''));
    frame.addEventListener('click', function () { open(frame); });
    frame.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        open(frame);
      }
    });
  });
})();
