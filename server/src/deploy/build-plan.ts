import { z } from 'zod'
import { MANIFEST_FILE } from '../preview/manifest.js'
import type { SandboxProvider } from '../sandbox/types.js'
import { normalizeWorkspacePath } from '../workspace/paths.js'

/**
 * 发布用的「构建计划」。三档推断，对应源码 deploy-executor.ts 的 detectBuildConfig / isStaticSite，
 * 但只保留静态站点需要的部分：清单优先 → package.json → 免构建纯 HTML。
 */

const buildManifestSchema = z.object({
  install: z.array(z.string().min(1)).optional(),
  build: z.array(z.string().min(1)).min(1).optional(),
  outputDir: z.string().min(1).optional(),
})

type PackageJson = {
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

export type BuildPlan =
  | { mode: 'build'; install?: string[]; build: string[]; outputDir: string; vite: boolean; source: 'manifest' | 'package' }
  | { mode: 'static'; entry: string }

/** 从构建脚本内容猜产物目录，源码 detectBuildConfig 的简化版 */
function guessOutputDir(script: string, pkg: PackageJson): string {
  if (/\bnext\b/.test(script)) return '.next'
  if (/--outDir\s+(\S+)/.exec(script)?.[1]) return /--outDir\s+(\S+)/.exec(script)![1]!
  if (pkg.devDependencies?.next || pkg.dependencies?.next) return '.next'
  return 'dist'
}

export async function readBuildPlan(sandbox: SandboxProvider, projectId: string): Promise<BuildPlan> {
  let pkg: PackageJson | null = null
  try {
    pkg = JSON.parse((await sandbox.readFile(projectId, 'package.json')).content) as PackageJson
  } catch {
    // 没有 package.json 是正常情况：AI 常生成纯 HTML + JS
  }

  // 1) 清单优先。读不到（文件不存在）才降级；存在但写错必须报错，不能静默忽略
  let manifestRaw: string | null = null
  try {
    manifestRaw = (await sandbox.readFile(projectId, MANIFEST_FILE)).content
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (!message.includes('文件不存在')) throw err
  }
  if (manifestRaw !== null) {
    const parsed = buildManifestSchema.parse(JSON.parse(manifestRaw))
    if (parsed.build) {
      return {
        mode: 'build',
        install: parsed.install,
        build: parsed.build,
        outputDir: normalizeWorkspacePath(parsed.outputDir ?? 'dist'),
        vite: parsed.build.some((arg) => arg.includes('vite')),
        source: 'manifest',
      }
    }
    if (parsed.outputDir && pkg?.scripts?.build) {
      // 只写了产物目录，也按清单的目录优先
      return {
        mode: 'build',
        install: parsed.install ?? (pkg ? ['npm', 'install'] : undefined),
        build: ['npm', 'run', 'build'],
        outputDir: normalizeWorkspacePath(parsed.outputDir),
        vite: !!(pkg.devDependencies?.vite ?? pkg.dependencies?.vite),
        source: 'manifest',
      }
    }
  }

  // 2) package.json 里有 build 脚本
  const scriptName = pkg?.scripts?.build ? 'build' : pkg?.scripts?.['build:prod'] ? 'build:prod' : null
  if (pkg && scriptName) {
    const script = pkg.scripts![scriptName]!
    return {
      mode: 'build',
      install: ['npm', 'install'],
      build: ['npm', 'run', scriptName],
      outputDir: normalizeWorkspacePath(guessOutputDir(script, pkg)),
      vite: !!(pkg.devDependencies?.vite ?? pkg.dependencies?.vite) || script.includes('vite'),
      source: 'package',
    }
  }

  // 3) 既没有构建命令也没有清单：把工作区里的静态文件原样发布
  const files = await sandbox.listFiles(projectId)
  const html = files.find((file) => file.path.toLowerCase() === 'index.html') ?? files.find((file) => file.path.toLowerCase().endsWith('.html'))
  if (!html) throw new Error('项目里没有构建脚本，也没有 index.html；请在 .vcode.json 里写 build 命令')
  return { mode: 'static', entry: html.path }
}
