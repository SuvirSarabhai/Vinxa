const { _electron } = require('playwright-core')
const assert = require('node:assert/strict')
const { join, resolve } = require('node:path')
const { mkdtempSync, mkdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
async function run() {
  const env = {
    ...process.env,
    VINXA_BACKEND: 'demo',
    VINXA_SMOKE_USER_DATA: mkdtempSync(join(tmpdir(), 'vinxa-actions-'))
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const app = await _electron.launch({
    executablePath: require('electron'),
    args: [resolve('.')],
    env
  })
  try {
    const p = await app.firstWindow()
    const errors = []
    p.on('pageerror', (error) => errors.push(error.message))
    p.setDefaultTimeout(6000)
    const button = (name) => p.getByRole('button', { name, exact: true })
    const go = (name) =>
      p
        .getByRole('navigation', { name: 'Main navigation' })
        .getByRole('button', { name, exact: true })
        .click()
    await go('Actions')
    assert.equal(await button('Verify release milestones').count(), 0)
    const sidebar = await p.locator('.app-sidebar').boundingBox(),
      back = await button('Go back').boundingBox()
    assert.ok(back.x >= sidebar.x + sidebar.width && back.y < 80)
    await button('Personal').click()
    await button('Prepare personal demo checklist').click()
    await button('Move to team').click()
    await button('Confirm move').click()
    assert.equal(await button('Prepare personal demo checklist').count(), 0)
    await go('Teams')
    await button('Open Product Ops').click()
    await button('Prepare personal demo checklist').click()
    await button('Mark done').click()
    await button('Completed').click()
    await button('Prepare personal demo checklist').waitFor()
    await button('Go back').click()
    await button('Open Product Ops').waitFor()
    await button('Go back').click()
    await button('My actions').waitFor()
    await button('Review suggestions').click()
    await button('Edit').first().click()
    await p
      .getByLabel('Title', { exact: true })
      .fill('Review revised acquisition costs')
    await button('Save for review').click()
    await button('Regenerate demo notes').click()
    await p
      .getByRole('heading', { name: 'Review revised acquisition costs' })
      .waitFor()
    await button('Accept').first().click()
    assert.equal(await button('Accept').count(), 1)
    await button('Go back').click()
    await button('By team').click()
    await button('Review revised acquisition costs').click()
    assert.equal(
      await p.getByLabel('Assignee', { exact: true }).inputValue(),
      ''
    )
    assert.equal(await p.getByLabel('Deadline').inputValue(), '')
    await button('Transcript · 20:14').click()
    await p.getByRole('blockquote').waitFor()
    await p
      .getByLabel('Title', { exact: true })
      .fill('Confirmed acquisition review')
    await button('Save changes').click()
    await button('Review suggestions').click()
    await button('Dismiss').click()
    await button('Regenerate demo notes').click()
    assert.equal(await button('Accept').count(), 0)
    await button('Go back').click()
    await button('Confirmed acquisition review').waitFor()
    await button('Personal').click()
    await button('+ New action').click()
    await p.getByLabel('Title', { exact: true }).fill('Follow up privately')
    await p.getByLabel('Description').fill('Prepare a private follow-up.')
    await button('Create action').click()
    await go('Teams')
    await button('Open Product Ops').click()
    assert.equal(await button('Follow up privately').count(), 0)
    await go('Actions')
    await button('Follow up privately').click()
    await button('Mark done').click()
    await button('Completed').click()
    await button('Follow up privately').click()
    await p.getByLabel('Status', { exact: true }).selectOption('In progress')
    await button('Save changes').click()
    await button('Open').click()
    await button('Follow up privately').click()
    await button('Delete').click()
    await button('Keep action').click()
    await button('Delete').click()
    await button('Confirm delete').click()
    assert.equal(await button('Follow up privately').count(), 0)
    await go('Teams')
    await button('Join a team').click()
    await p.getByLabel('Team code').fill('EXPIRED-DEMO')
    await p
      .getByRole('dialog')
      .getByRole('button', { name: 'Join a team' })
      .click()
    await p.getByRole('alert').filter({ hasText: 'expired' }).waitFor()
    await p.getByLabel('Team code').fill('INVALID')
    await p
      .getByRole('dialog')
      .getByRole('button', { name: 'Join a team' })
      .click()
    await p.getByRole('alert').filter({ hasText: 'invalid' }).waitFor()
    await p.getByLabel('Team code').fill('FINANCE-DEMO')
    await p
      .getByRole('dialog')
      .getByRole('button', { name: 'Join a team' })
      .click()
    await p.getByRole('heading', { name: 'Finance team' }).waitFor()
    assert.equal(await button('Invite member').count(), 0)
    await go('Teams')
    await button('Create team').click()
    await p.getByLabel('Team name').fill('Launch planning')
    await p
      .getByRole('dialog')
      .getByRole('button', { name: 'Create team' })
      .click()
    await button('Members').click()
    assert.ok(await p.getByLabel('Role for Me').isDisabled())
    await button('Leave team').click()
    await p
      .getByRole('dialog')
      .getByRole('button', { name: 'Leave team' })
      .click()
    await p
      .getByRole('alert')
      .filter({ hasText: 'Another admin is required' })
      .waitFor()
    await button('Cancel').click()
    await button('Invite member').click()
    await p.getByLabel('Email address').fill('member@example.test')
    await p
      .getByRole('dialog')
      .getByRole('button', { name: 'Invite member' })
      .click()
    await button('Cancel invitation').waitFor()
    await button('Invite member').click()
    await p.getByLabel('Email address').fill('member@example.test')
    await p
      .getByRole('dialog')
      .getByRole('button', { name: 'Invite member' })
      .click()
    await p
      .getByRole('alert')
      .filter({ hasText: 'pending invitation' })
      .waitFor()
    await button('Cancel').click()
    await button('Cancel invitation').click()
    assert.equal(await button('Cancel invitation').count(), 0)
    await go('Teams')
    await button('Open Product Ops').click()
    await button('Members').click()
    await button('Remove').click()
    await p
      .getByRole('dialog')
      .getByRole('button', { name: 'Remove member' })
      .click()
    await p
      .locator('.demo-switch')
      .getByRole('button', { name: 'Actions', exact: true })
      .click()
    const releasedTask = p
      .getByRole('row')
      .filter({ hasText: 'Verify release milestones' })
    await releasedTask.getByText('Unassigned').waitFor()
    await go('Teams')
    await button('Open Finance team').click()
    await button('+ New action').click()
    await p.getByLabel('Title', { exact: true }).fill('Finance follow-up')
    assert.equal(await p.getByLabel('Ownership').inputValue(), 'finance')
    await button('Create action').click()
    await go('Actions')
    await button('Finance follow-up').waitFor()
    await go('Teams')
    await button('Open Finance team').click()
    await button('Leave team').click()
    await p
      .getByRole('dialog')
      .getByRole('button', { name: 'Leave team' })
      .click()
    assert.equal(await button('Open Finance team').count(), 0)
    await go('Actions')
    assert.equal(await button('Finance follow-up').count(), 0)
    await p.getByLabel('Demo notifications').click()
    await button('Mark read').first().click()
    await button('Mark unread').first().click()
    await p
      .getByRole('button', { name: /Unread · Invitation to Customer Success/ })
      .click()
    await button('Accept invitation').click()
    await p
      .getByRole('heading', { name: 'Customer Success', exact: true })
      .waitFor()
    await go('Settings')
    await p.getByRole('tab', { name: 'Notifications' }).click()
    await button('Preview notification').click()
    await button('Snooze').click()
    await p.getByText('Snoozed for 10 minutes').waitFor()
    const artifacts = resolve('release/actions-teams')
    mkdirSync(artifacts, { recursive: true })
    for (const width of [900, 1440]) {
      await p.setViewportSize({ width, height: 900 })
      for (const page of ['Actions', 'Teams']) {
        await go(page)
        await p.screenshot({
          path: join(artifacts, page.toLowerCase() + '-' + width + '.png')
        })
        assert.ok(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth
          )
        )
      }
    }
    assert.deepEqual(errors, [])
    console.log(
      'PASS navigation, task lifecycle and privacy, suggestion editing and regeneration, team roles and membership, invitation validation, notification routing and preview'
    )
  } finally {
    await app.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
