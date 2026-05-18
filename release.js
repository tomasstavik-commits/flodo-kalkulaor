const { execSync } = require('child_process')
const readline = require('readline')
const fs = require('fs')
const path = require('path')
const https = require('https')

// Načti .env kvůli GH_TOKEN
try { require('dotenv').config({ path: path.join(__dirname, '.env') }) } catch (e) {}

const GH_TOKEN = process.env.GH_TOKEN
const GH_OWNER = process.env.GH_OWNER || 'tomasstavik-commits'
const GH_REPO  = process.env.GH_REPO  || 'flodo-kalkulaor'

if (!GH_TOKEN) {
  console.error('\n  CHYBA: GH_TOKEN není nastaven v .env souboru!')
  console.error('  Přidej do .env: GH_TOKEN=github_pat_...\n')
  process.exit(1)
}

function ghRequest(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null
    const options = {
      hostname: 'api.github.com',
      path: path,
      method: method,
      headers: {
        'Authorization': `token ${GH_TOKEN}`,
        'User-Agent': 'FLODO-Release-Tool',
        'Accept': 'application/vnd.github.v3+json',
        'Content-Type': 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {})
      }
    }
    const req = https.request(options, (res) => {
      let d = ''
      res.on('data', c => d += c)
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(d) }) }
        catch { resolve({ status: res.statusCode, body: d }) }
      })
    })
    req.on('error', reject)
    if (data) req.write(data)
    req.end()
  })
}

async function initRepo() {
  // Zkontroluj jestli repo má obsah
  const res = await ghRequest('GET', `/repos/${GH_OWNER}/${GH_REPO}/contents/`)
  if (res.status === 200) return // Repo má obsah, OK

  console.log('  Inicializuji repozitar na GitHubu...')
  // Vytvor README.md soubor
  await ghRequest('PUT', `/repos/${GH_OWNER}/${GH_REPO}/contents/README.md`, {
    message: 'init',
    content: Buffer.from('# FLODO Kalkulator\n').toString('base64')
  })
  console.log('  Repozitar inicializovan!')
}

async function publishDrafts() {
  const res = await ghRequest('GET', `/repos/${GH_OWNER}/${GH_REPO}/releases`)
  if (res.status !== 200) return
  for (const release of res.body) {
    if (release.draft) {
      await ghRequest('PATCH', `/repos/${GH_OWNER}/${GH_REPO}/releases/${release.id}`, { draft: false })
      console.log(`  Publikovan: ${release.tag_name}`)
    }
  }
}

async function main() {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))

  console.log('\n  FLODO Kalkulator - Release Tool')
  console.log('  ================================')
  console.log(`\n  Aktualni verze: ${pkg.version}\n`)

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })

  rl.question('  Zadej novou verzi (napr. 1.0.5): ', async (newVer) => {
    rl.close()
    if (!newVer.trim()) { console.log('\n  CHYBA: Nezadal jsi verzi!'); process.exit(1) }
    newVer = newVer.trim()

    // Aktualizuj package.json
    pkg.version = newVer
    fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2), 'utf8')
    console.log(`\n  package.json aktualizovan: ${newVer}`)

    // Smaz stare soubory z dist/
    const distDir = path.join(__dirname, 'dist')
    if (fs.existsSync(distDir)) {
      fs.readdirSync(distDir).forEach(file => {
        const ext = path.extname(file).toLowerCase()
        if (ext === '.exe' || ext === '.blockmap' || ext === '.yml') {
          fs.unlinkSync(path.join(distDir, file))
        }
      })
      console.log('  Stare soubory smazany z dist/')
    }

    // Inicializuj repo pokud je prazdny
    await initRepo()

    console.log('\n  Spoustim build a nahravani na GitHub...\n')
    process.env.GH_TOKEN = GH_TOKEN

    try {
      execSync('npx electron-builder --win --x64 --publish always', { stdio: 'inherit' })

      // Publikuj vsechny drafty
      console.log('\n  Publikuji release...')
      await publishDrafts()

      console.log(`\n  ================================`)
      console.log(`  Release v${newVer} uspesne publikovan!`)
      console.log(`  ================================\n`)
    } catch (e) {
      console.log('\n  Build selhal - zkontroluj log\n')
    }
  })
}

main()
