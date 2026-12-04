const fs = require('node:fs')
const path = require('node:path')

// Windows v10 credentials use the original profile's encrypted OSCrypt key.
// Copy only that encrypted state into an isolated, temporary Electron profile.
function prepareCryptoProfile(directory, profile) {
  const state = JSON.parse(fs.readFileSync(path.join(profile, 'Local State'), 'utf8'))
  if (!state.os_crypt || typeof state.os_crypt.encrypted_key !== 'string') {
    throw Error('The selected profile has no Windows encryption state.')
  }
  fs.mkdirSync(directory, { recursive: true })
  const temporary = fs.mkdtempSync(path.join(path.resolve(directory), 'crypto-'))
  fs.writeFileSync(path.join(temporary, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: state.os_crypt.encrypted_key } }), { flag: 'wx', mode: 0o600 })
  return temporary
}

function cleanupCryptoProfile(directory, temporary) {
  const parent = path.resolve(directory), target = path.resolve(temporary)
  const relative = path.relative(parent, target)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || path.dirname(target) !== parent || !path.basename(target).startsWith('crypto-')) {
    throw Error('Temporary encryption profile must stay inside the replay directory.')
  }
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw Error('Linked encryption profile refused.')
  // The resolved target is a directly owned crypto-* directory under parent.
  fs.rmSync(target, { recursive: true, force: true })
}

module.exports = { prepareCryptoProfile, cleanupCryptoProfile }
