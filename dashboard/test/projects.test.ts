import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// an install from before projects: a home folder in config, lists and a role with no owner
const dir = process.env.FLEET_DIR = mkdtempSync(join(tmpdir(), 'fleet-projects-'))
writeFileSync(join(dir, 'config.json'), JSON.stringify({ port: 1, key: 'k', cwd: '/work/shop', docs_folders: ['/work/shop'], tests_folder: '/work/shop/runs' }))
const { db, config } = await import('../server/store.ts')
db.exec("INSERT INTO lists (name) VALUES ('Build'); INSERT INTO roles (name, title, created_at) VALUES ('chief', 'Chief', 1)")
const p = await import('../server/projects.ts')

it('makes one project from the home folder and gives it everything', () => {
  const [only, ...rest] = p.all()
  expect(rest).toEqual([])
  expect(only).toMatchObject({ name: 'shop', folder: '/work/shop' })
  expect(JSON.parse(only.settings)).toEqual({ docs_folders: ['/work/shop'], tests_folder: '/work/shop/runs' })
  expect(config.current_project).toBe(only.id)
  expect(db.prepare('SELECT count(*) n FROM lists WHERE project_id IS NOT ?').get(only.id)).toEqual({ n: 0 })
  expect(db.prepare('SELECT project_id FROM roles').get()).toEqual({ project_id: only.id })
})

it('running again changes nothing, and a later ownerless list joins the current project', () => {
  db.exec("INSERT INTO projects (name, folder, created_at) VALUES ('game', '/work/game', 1)")
  const game = p.all().find(x => x.name === 'game')!
  db.prepare('UPDATE lists SET project_id = ? WHERE name = ?').run(game.id, 'Build')
  db.exec("INSERT INTO lists (name) VALUES ('New')")
  p.ensure()
  expect(p.all()).toHaveLength(2)
  expect(db.prepare("SELECT project_id FROM lists WHERE name = 'Build'").get()).toEqual({ project_id: game.id }) // not moved back
  expect(db.prepare("SELECT project_id FROM lists WHERE name = 'New'").get()).toEqual({ project_id: config.current_project })
})

it('finds the project a folder is in', () => {
  expect(p.forFolder('/work/shop/app/src')?.name).toBe('shop')
  expect(p.forFolder('/work/shopping')).toBeNull() // a name that only starts the same is not inside
  expect(p.forFolder('/elsewhere')).toBeNull()
})

it('paused agents: only this project\'s and the ones in no project', () => {
  const paused = ['/work/shop/app', '/work/game', '/elsewhere'].map(cwd => ({ cwd }))
  p.use(p.all().find(x => x.name === 'game')!.id)
  expect(p.mine(paused).map(x => x.cwd)).toEqual(['/work/game', '/elsewhere'])
})

it('a sub-project shows its own notes and agents, the project shows everything, labelled', async () => {
  const { lists, addIdea, createList } = await import('../server/ideas.ts')
  const code = mkdtempSync(join(tmpdir(), 'fleet-sub-')) // its code sits outside the project's folder
  const shop = p.all().find(x => x.name === 'shop')!, game = p.all().find(x => x.name === 'game')!
  p.use(shop.id)
  p.addArea('Tools'); p.addArea('Money')
  expect(() => p.addSub(shop.id, 'Kit', ['Nope'], code)).toThrow(/no area/)
  const kit = p.addSub(shop.id, 'Kit', ['Tools'], code)
  const folder = (name: string) => Number(db.prepare('INSERT INTO folders (name, project_id) VALUES (?, ?)').run(name, shop.id).lastInsertRowid)
  const inTools = folder('Tools'), inMoney = folder('Money')
  addIdea('mine', 'Brain Dump', { area: 'Tools' }); addIdea('other', 'Brain Dump')
  createList('Steps', undefined, 'checklist')
  const agents = [
    { name: 'filed', cwd: '/work/shop', folder_id: inTools, status: 'done' }, { name: 'code', cwd: code + '/src', folder_id: null, status: 'done' },
    { name: 'moved', cwd: code, folder_id: inMoney, status: 'done' }, { name: 'shop', cwd: '/work/shop', folder_id: null, status: 'done' },
    { name: 'stuck', cwd: '/work/game', folder_id: null, status: 'needs_you' }, { name: 'game', cwd: '/work/game', folder_id: null, status: 'done' }, { name: 'none', cwd: '/x', folder_id: null, status: 'done' },
  ]
  const seen = () => p.shown(agents).map(a => [a.name, a.project])
  expect(seen()).toEqual([['filed', 'Kit'], ['code', 'Kit'], ['moved', null], ['shop', null], ['stuck', 'game'], ['none', null]])
  p.use(game.id)
  p.useSub(kit) // opens its project too
  expect(config).toMatchObject({ current_project: shop.id, current_sub: kit })
  expect(seen()).toEqual([['filed', null], ['code', null], ['stuck', 'game']])
  expect(p.mine(agents).map(a => a.name)).toEqual(['filed', 'code'])
  expect(lists(p.sub()).map(l => [l.name, l.open])).toEqual(expect.arrayContaining([['Brain Dump', 1]]))
  expect(lists(p.sub()).some(l => l.name === 'Steps')).toBe(false)
  p.updateArea(p.areas().find(a => a.name === 'Tools')!.id, { name: 'Gear' })
  expect(p.sub()!.areas).toEqual(['Gear']) // a renamed area stays in its sub-project
  expect(p.docs().folders).toEqual([code])
  p.use(shop.id)
  expect(p.sub()).toBeNull()
  p.removeSub(kit)
  expect(p.subs()).toEqual([])
  db.exec("DELETE FROM lists WHERE name = 'Steps'; DELETE FROM ideas; DELETE FROM folders; DELETE FROM areas")
})

it('switching loads the other project: its folder, its settings, only its lists', async () => {
  const { lists, createList } = await import('../server/ideas.ts')
  const shop = p.all().find(x => x.name === 'shop')!, game = p.all().find(x => x.name === 'game')!
  p.use(shop.id)
  expect(lists().map(l => l.name).sort()).toEqual(['Brain Dump', 'New']) // Brain Dump is the list every install starts with
  p.use(game.id)
  expect(config).toMatchObject({ current_project: game.id, cwd: '/work/game' })
  expect(config.docs_folders).toBeUndefined() // the shop's Docs folders did not follow
  createList('Levels')
  expect(lists().map(l => l.name)).toEqual(['Brain Dump', 'Build', 'Levels']) // its own Brain Dump
  p.use(shop.id)
  expect(config.docs_folders).toEqual(['/work/shop']) // and came back with it
  expect(lists().map(l => l.name).sort()).toEqual(['Brain Dump', 'New']) // Brain Dump is the list every install starts with
  expect(() => p.use(999)).toThrow()
})

it('two projects can use the same list name, and each keeps its own notes', async () => {
  const { lists, ideas, addIdea, createList, updateList, deleteList } = await import('../server/ideas.ts')
  const shop = p.all().find(x => x.name === 'shop')!, game = p.all().find(x => x.name === 'game')!
  p.use(shop.id)
  createList('Build') // the game already has a Build
  addIdea('shop note')
  addIdea('shop build', 'Build')
  p.use(game.id)
  addIdea('game note')
  expect(ideas('Brain Dump').map(i => i.text)).toEqual(['game note'])
  expect(ideas().map(i => i.text)).toEqual(['game note'])
  expect(lists().find(l => l.name === 'Brain Dump')).toMatchObject({ open: 1 })
  updateList(lists().find(l => l.name === 'Build')!.id, { name: 'Make' }) // renaming one leaves the other's notes alone
  deleteList(lists().find(l => l.name === 'Levels')!.id)
  p.use(shop.id)
  expect(ideas('Build').map(i => i.text)).toEqual(['shop build'])
  expect(ideas().map(i => i.text).sort()).toEqual(['shop build', 'shop note'])
  // a note the command line left without a project joins the one you are in, in the list it named
  db.exec("INSERT INTO ideas (list, text, created_at) VALUES ('Brain Dump', 'from the cli', 1); INSERT INTO lists (name) VALUES ('Brain Dump')")
  expect(ideas('Brain Dump').map(i => i.text)).toEqual(['shop note', 'from the cli'])
  expect(lists().filter(l => l.name === 'Brain Dump')).toHaveLength(1)
})

it('shows the agents of the project you are in, ones in no project, and any that need you', () => {
  p.use(p.all().find(x => x.name === 'shop')!.id)
  const agents = [{ name: 'a', cwd: '/work/shop/app', status: 'working' }, { name: 'b', cwd: '/work/game', status: 'working' },
    { name: 'c', cwd: '/work/game', status: 'needs_you' }, { name: 'd', cwd: '/elsewhere', status: 'done' }]
  expect(p.shown(agents).map(a => [a.name, a.project])).toEqual([['a', null], ['c', 'game'], ['d', null]])
})

it('a note can move to another project, and a share names its project only when there is a choice', async () => {
  const { ideas, addIdea, moveTo } = await import('../server/ideas.ts')
  const { takeSchema } = await import('../server/shares.ts')
  const shop = p.all().find(x => x.name === 'shop')!, game = p.all().find(x => x.name === 'game')!
  p.use(shop.id)
  const id = addIdea('a reel about level design', 'Shared')
  moveTo([id], { project: game.id })
  expect(ideas('Shared')).toEqual([])
  p.use(game.id)
  expect(ideas('Shared').map(i => i.id)).toEqual([id])
  expect(() => moveTo([id], { project: 999 })).toThrow()
  expect(takeSchema(['shop']).required).not.toContain('project')
  expect((takeSchema(['shop', 'game']).properties as any).project.enum).toEqual(['shop', 'game', ''])
  p.use(shop.id)
})

it('notes move into and out of a sub-project, several at once, and none when one is wrong', async () => {
  const { addIdea, moveTo, idea, updateList, lists } = await import('../server/ideas.ts')
  const shop = p.all().find(x => x.name === 'shop')!, game = p.all().find(x => x.name === 'game')!
  p.use(shop.id)
  for (const a of ['Food', 'Search', 'Money']) p.addArea(a)
  const kit = p.addSub(shop.id, 'Kit', ['Food', 'Search'], tmpdir())
  const a = addIdea('a', 'Plans'), b = addIdea('b', 'Plans', { area: 'Search' }), c = addIdea('c', 'Plans', { area: 'Money' })
  const at = () => [a, b, c].map(id => { const i = idea(id)!; return [i.project_id, i.list, i.area] })
  expect(() => moveTo([a, 999999], { sub: kit })).toThrow()
  expect(idea(a)!.area).toBeNull()
  expect(() => moveTo([], { sub: kit })).toThrow()
  expect(() => moveTo([a], { sub: 999 })).toThrow()
  moveTo([a, b], { sub: kit })
  expect(at()).toEqual([[shop.id, 'Plans', 'Food'], [shop.id, 'Plans', 'Search'], [shop.id, 'Plans', 'Money']]) // an area of its own stays
  expect(p.subOf(idea(a)!)?.name).toBe('Kit')
  moveTo([a, b, c], { project: shop.id }) // out of the part, still in the project
  expect(at().map(x => x[2])).toEqual([null, null, 'Money'])
  moveTo([c], { project: game.id }) // that project has no Money area
  expect(at()[2]).toEqual([game.id, 'Plans', null])
  p.use(game.id)
  updateList(lists().find(l => l.name === 'Plans')!.id, { archived: true })
  moveTo([a], { project: game.id }) // its list is put away there: it must not vanish with it
  expect(at()[0]).toEqual([game.id, 'Brain Dump', null])
  moveTo([a], { sub: kit }) // from another project straight into a part
  expect(at()[0]).toEqual([shop.id, 'Brain Dump', 'Food'])
  p.use(shop.id)
  p.removeSub(kit)
  db.exec("DELETE FROM ideas; DELETE FROM areas; DELETE FROM lists WHERE name = 'Plans'")
})

it('a sub-project has its own lists and areas: changing one there leaves everyone else\'s alone', async () => {
  const { addIdea, idea, createList, updateList, deleteList, lists } = await import('../server/ideas.ts')
  const shop = p.all().find(x => x.name === 'shop')!
  p.use(shop.id)
  const food = p.addArea('Food'); p.addArea('Gear')
  db.prepare('INSERT INTO folders (name, project_id) VALUES (?, ?)').run('Food', shop.id)
  const kit = p.addSub(shop.id, 'Kit', ['Food'], tmpdir()), rig = p.addSub(shop.id, 'Rig', ['Gear'], tmpdir())
  createList('Ideas'); createList('Empty')
  const mine = addIdea('mine', 'Ideas', { area: 'Food' }), theirs = addIdea('theirs', 'Ideas', { area: 'Gear' })
  const names = () => lists(p.sub()).map(l => l.name).sort(), of = (n: string) => lists().find(l => l.name === n)!.id
  p.useSub(kit)
  expect(names()).toEqual(['Brain Dump', 'Ideas']) // no empty list of the whole project
  createList('Menu', undefined, 'ideas', p.sub())
  expect(names()).toEqual(['Brain Dump', 'Ideas', 'Menu']) // its own shows while empty
  expect(() => createList('Menu', undefined, 'ideas', p.sub())).toThrow(/already/)
  updateList(of('Ideas'), { name: 'Dishes' }, p.sub())
  expect([idea(mine)!.list, idea(theirs)!.list]).toEqual(['Dishes', 'Ideas'])
  expect(names()).toEqual(['Brain Dump', 'Dishes', 'Menu'])
  expect(() => updateList(of('Ideas'), { archived: true }, p.sub())).toThrow(/other parts/)
  p.useSub(rig)
  createList('Menu', undefined, 'ideas', p.sub()) // the same name in two parts
  const bolts = addIdea('bolts', 'Menu', { area: 'Gear' })
  p.useSub(kit)
  const soup = addIdea('soup', 'Menu', { area: 'Food' })
  deleteList(of('Menu'), p.sub())
  expect([idea(soup)!.list, idea(bolts)!.list]).toEqual(['Brain Dump', 'Menu'])
  expect(names()).toEqual(['Brain Dump', 'Dishes'])
  updateList(of('Dishes'), { name: 'Plates' }, p.sub()) // all its own: a plain rename
  expect(idea(mine)!.list).toBe('Plates')
  // areas
  expect(p.areasHere().map(a => a.name)).toEqual(['Food'])
  expect(() => p.removeArea(food)).toThrow(/only area/)
  p.addArea('Drinks')
  expect(p.sub()!.areas).toEqual(['Food', 'Drinks'])
  p.updateArea(food, { name: 'Meals' })
  expect(db.prepare('SELECT name FROM folders WHERE project_id = ?').all(shop.id)).toEqual([{ name: 'Meals' }])
  p.use(shop.id)
  expect(p.areasHere()).toHaveLength(3)
  p.removeSub(kit); p.removeSub(rig)
  db.exec("DELETE FROM ideas; DELETE FROM areas; DELETE FROM folders; DELETE FROM lists WHERE name IN ('Ideas', 'Empty', 'Menu', 'Plates')")
})

it('an agent you moved is where you put it, whatever its folder or where it runs', () => {
  const shop = p.all().find(x => x.name === 'shop')!, game = p.all().find(x => x.name === 'game')!
  p.use(shop.id); p.addArea('Food'); p.addArea('Money')
  const kit = p.addSub(shop.id, 'Kit', ['Food'], tmpdir())
  const folder = (name: string) => Number(db.prepare('INSERT INTO folders (name, project_id) VALUES (?, ?)').run(name, shop.id).lastInsertRowid)
  const food = folder('Food'), money = folder('Money'), loose = folder('Loose')
  expect([food, money, loose, null].map(p.folderPlace)).toEqual([`sub:${kit}`, `${shop.id}`, null, null])
  const put = (key: string, id: number) => db.prepare('INSERT INTO placements (key, folder_id) VALUES (?, ?)').run(key, id)
  put('sid:a', food); put('sid:b', money)
  p.moveAgents(['sid:a', 'sid:b', 'name:c'], `sub:${kit}`)
  expect(db.prepare('SELECT key FROM placements').all()).toEqual([{ key: 'sid:a' }]) // b's folder belongs elsewhere
  // one wrong key or place: nothing moves
  expect(() => p.moveAgents(['sid:a', 'nope'], `${game.id}`)).toThrow()
  expect(() => p.moveAgents(['sid:a'], 'sub:999')).toThrow()
  expect(() => p.moveAgents([], `${game.id}`)).toThrow()
  expect([...p.agentPlaces().values()]).toEqual(Array(3).fill(`sub:${kit}`))
  p.moveAgents(['name:c'], `${game.id}`)
  const agents = [{ name: 'a', key: 'sid:a', folder_id: food }, { name: 'c', key: 'name:c', folder_id: null }, { name: 'd', key: 'sid:d', folder_id: null }]
    .map(a => ({ ...a, cwd: '/work/shop', status: 'done', place: p.agentPlaces().get(a.key) ?? null }))
  const seen = () => p.shown(agents).map(a => [a.name, a.project, a.place])
  expect(seen()).toEqual([['a', 'Kit', `sub:${kit}`], ['d', null, `${shop.id}`]]) // the project shows its parts' agents too
  p.useSub(kit)
  expect(seen()).toEqual([['a', null, `sub:${kit}`]])
  expect(p.mine(agents).map(a => a.name)).toEqual(['a'])
  p.use(game.id)
  expect(seen()).toEqual([['c', null, `${game.id}`]])
  p.use(shop.id)
  expect(p.about(p.spotAt(`sub:${kit}`)!)).toContain(`The code for Kit is in ${tmpdir()}`)
  p.removeSub(kit) // back to where they run
  expect(p.shown([{ ...agents[0], place: `sub:${kit}` }]).map(a => a.place)).toEqual([`${shop.id}`])
  expect([...p.agentPlaces().keys()]).toEqual(['name:c'])
  db.exec('DELETE FROM agent_places; DELETE FROM placements; DELETE FROM folders; DELETE FROM areas')
})

it('all projects at once: every note, list and agent, each saying where it belongs', async () => {
  const { addIdea, idea, ideas, lists, listsEverywhere, overview, updateIdea, prioritized } = await import('../server/ideas.ts')
  const shop = p.all().find(x => x.name === 'shop')!, game = p.all().find(x => x.name === 'game')!
  p.use(game.id); p.addArea('Levels'); p.use(shop.id); p.addArea('Food')
  const kit = p.addSub(shop.id, 'Kit', ['Food'], tmpdir())
  expect(new Set(p.spots().map(s => s.color)).size).toBe(p.spots().length) // told apart by color
  const a = addIdea('general', 'Plans'), b = addIdea('soup', 'Plans', { area: 'Food' }), c = addIdea('boss', 'Plans', { project: game.id, area: 'Levels' })
  expect(() => addIdea('x', 'Plans', { project: game.id, area: 'Food' })).toThrow(/area/) // not one of that project's
  p.useAll()
  expect(p.sub()).toBeNull()
  expect(ideas('Plans', p.everything()).map(i => p.placer()(i)).sort()).toEqual([`${shop.id}`, `sub:${kit}`, `${game.id}`].sort())
  expect(overview().filter(o => o.open).map(o => [o.name, o.lists.map(l => [l.name, l.open])])).toEqual(expect.arrayContaining([['shop', [['Plans', 1]]], ['Kit', [['Plans', 1]]], ['game', [['Plans', 1]]]]))
  expect(listsEverywhere().filter(l => l.name === 'Plans').map(l => l.open)).toEqual([3]) // one row per name
  updateIdea(c, { list: 'Bosses', area: null, priority: 2 }) // changed from here, it stays in its project
  expect(idea(c)).toMatchObject({ project_id: game.id, list: 'Bosses' })
  expect(prioritized(true).map(i => i.id)).toEqual([c])
  const agents = [{ name: 'a', cwd: '/work/shop', folder_id: null, status: 'done' }, { name: 'c', cwd: '/work/game', folder_id: null, status: 'done' }, { name: 'n', cwd: '/x', folder_id: null, status: 'done' }]
  expect(p.shown(agents).map(x => [x.name, x.project])).toEqual([['a', 'shop'], ['c', 'game'], ['n', null]])
  expect(p.mine(agents)).toHaveLength(3)
  expect(p.areasHere().map(x => x.name).sort()).toEqual(['Food', 'Levels'])
  expect(p.docs().folders.length).toBeGreaterThan(1)
  p.useSub(kit) // opening one ends it
  expect(p.everything()).toBe(false)
  expect(lists(p.sub()).find(l => l.name === 'Plans')!.open).toBe(1)
  p.removeSub(kit); p.use(shop.id)
  void [a, b]
  db.exec("DELETE FROM ideas; DELETE FROM areas; DELETE FROM lists WHERE name IN ('Plans', 'Bosses')")
})

it('adds a project from a real folder, and removes only an empty one', () => {
  expect(() => p.add('x', 'relative/path')).toThrow()
  expect(() => p.add('x', join(dir, 'missing'))).toThrow()
  // a bare name finds the folder called that, or makes one in ~/Projects
  const home = process.env.HOME
  process.env.HOME = join(dir, 'home')
  mkdirSync(join(dir, 'home', 'Desktop', 'Work', 'Found'), { recursive: true })
  const found = p.add('', 'found'), made = p.add('', 'Fresh')
  expect(p.all().find(x => x.id === found)).toMatchObject({ name: 'found', folder: join(dir, 'home', 'Desktop', 'Work', 'Found') })
  expect(p.all().find(x => x.id === made)).toMatchObject({ name: 'Fresh', folder: join(dir, 'home', 'Projects', 'Fresh') })
  process.env.HOME = home
  const id = p.add('', dir + '/')
  expect(p.all().find(x => x.id === id)).toMatchObject({ name: dir.split('/').pop(), folder: dir })
  expect(() => p.add('again', dir)).toThrow()
  expect(() => p.remove(config.current_project!)).toThrow()
  expect(() => p.remove(p.all().find(x => x.name === 'game')!.id)).toThrow() // it owns lists
  p.remove(id) // its empty Brain Dump goes with it
  expect(p.all().some(x => x.id === id)).toBe(false)
  expect(db.prepare('SELECT count(*) n FROM lists WHERE project_id = ?').get(id)).toEqual({ n: 0 })
})
