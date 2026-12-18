export const kinds = {
  Traffic: 'car',
  Crash: 'ambulance',
  Police: 'siren',
  'Road work': 'construction',
}

export async function community(action, fields = {}) {
  const response = await fetch('/community', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...fields }),
    signal: AbortSignal.timeout(6000),
  })
  if (!response.ok) throw Error(await response.text())
  return response.json()
}

// Guests keep reports on the device. Signing in never uploads guest history.
export class Reports {
  constructor(region, change) {
    this.region = region
    this.change = change
    this.key = 'reports:' + region
    this.local = JSON.parse(localStorage.getItem(this.key) || '[]')
    this.public = []
    this.user = null
    this.last = ''
    this.publish()
    this.refresh()
    setInterval(() => this.refresh(), 30000)
    window.addEventListener('online', () => this.refresh())
  }
  publish() {
    const active = (r) => r.expires > Date.now()
    this.local = this.local.filter(active)
    this.public = this.public.filter(active)
    localStorage.setItem(this.key, JSON.stringify(this.local))
    const reports = [...this.local, ...this.public].slice(0, 64)
    const key = JSON.stringify(reports)
    if (this.last === key) return
    this.last = key
    this.change(reports.map((r) => ({ ...r, icon: kinds[r.name] })))
  }
  async refresh() {
    this.publish()
    if (!navigator.onLine || document.hidden) return
    const sequence = (this.ticket = (this.ticket || 0) + 1)
    try {
      const result = await community('feed', { region: this.region })
      if (this.ticket !== sequence) return
      this.user = result.user
      this.public = result.reports
      this.publish()
    } catch {
      /* Cached reports expire as usual while disconnected. */
    }
  }
  async add(name, point) {
    if (this.user) {
      await community('add', { region: this.region, kind: name, point })
      await this.refresh()
    } else {
      this.local.push({ name, point, localId: crypto.randomUUID(), expires: Date.now() + 1800000 })
      this.publish()
    }
  }
  async update(report, keep) {
    if (report.id) {
      await community(keep ? 'confirm' : 'clear', { id: report.id })
      await this.refresh()
    } else {
      const item = this.local.find((r) => r.localId === report.localId)
      if (item) item.expires = keep ? Date.now() + 1800000 : 0
      this.publish()
    }
  }
}

export function correctionForm(container, point, success) {
  const form = document.createElement('form')
  form.innerHTML =
    '<label>Issue<select name="kind"><option>Address</option><option>Missing building</option><option>Road</option></select></label>' +
    '<label>What needs fixing?<input name="note" required minlength="3" maxlength="400" autocomplete="off" placeholder="Describe the map change"></label>' +
    '<p role="alert"></p><button class="primary">Send for review</button>'
  form.onsubmit = async (event) => {
    event.preventDefault()
    const submit = form.querySelector('button')
    submit.disabled = true
    try {
      await community('correction', { point, ...Object.fromEntries(new FormData(form)) })
      success()
    } catch (error) {
      form.querySelector('[role=alert]').textContent = error.message
    } finally {
      submit.disabled = false
    }
  }
  container.append(form)
}

export function accountForm(container, success) {
  const form = document.createElement('form')
  form.innerHTML =
    '<label>Username<input name="user" required autocomplete="username" minlength="3" maxlength="32" pattern="[A-Za-z0-9_]+"></label>' +
    '<label>Password<input type="password" required name="password" autocomplete="current-password" minlength="12" placeholder="At least 12 characters"></label>' +
    '<p role="alert"></p><button class="primary" value="login">Sign in</button><button class="choice" value="register">Create account</button>'
  form.onsubmit = async (event) => {
    event.preventDefault()
    const submit = event.submitter
    submit.disabled = true
    try {
      const { user } = await community(submit.value, Object.fromEntries(new FormData(form)))
      success(user)
    } catch (error) {
      form.querySelector('p').textContent = error.message
    } finally {
      submit.disabled = false
    }
  }
  container.append(form)
}
