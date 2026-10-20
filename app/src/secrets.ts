import type { SecretField } from './api'

/** 分类模板：仅预填字段名与推荐敏感标志，不构成类型系统 */
export interface SecretTemplate {
  category: string
  glyph: string
  /** 头像渐变色（与账号 avatarColor 色系一致，按分类固定） */
  color: string
  fields: SecretField[]
}

const f = (k: string, secret = false): SecretField => ({ k, v: '', secret })

export const SECRET_TEMPLATES: SecretTemplate[] = [
  {
    category: '云服务器',
    glyph: '☁',
    color: 'linear-gradient(135deg, #ff9f0a, #f07300)',
    fields: [f('IP / 主机'), f('端口'), f('用户'), f('密码', true), f('SSH 私钥', true)],
  },
  {
    category: 'SSH 密钥',
    glyph: '⇄',
    color: 'linear-gradient(135deg, #30d158, #087f5c)',
    fields: [f('名称'), f('公钥'), f('私钥', true), f('口令', true)],
  },
  {
    category: 'API 密钥',
    glyph: '⌘',
    color: 'linear-gradient(135deg, #5e5ce6, #3634a3)',
    fields: [f('服务'), f('Key / Token', true), f('Secret', true), f('到期时间')],
  },
  {
    category: '数据库',
    glyph: '⛁',
    color: 'linear-gradient(135deg, #64d2ff, #0a6ea4)',
    fields: [f('主机'), f('端口'), f('数据库'), f('用户'), f('密码', true)],
  },
  {
    category: '恢复码',
    glyph: '≡',
    color: 'linear-gradient(135deg, #ff375f, #c1103f)',
    fields: [f('平台'), f('恢复码', true)],
  },
  {
    category: '许可证',
    glyph: '✦',
    color: 'linear-gradient(135deg, #bf5af2, #8944ab)',
    fields: [f('产品'), f('License Key', true), f('到期时间')],
  },
  {
    category: '通用机密',
    glyph: '◇',
    color: 'linear-gradient(135deg, #8e8e93, #48484a)',
    fields: [],
  },
]

/** 分类 → 视觉（列表 / 详情头像用）；未知分类回退通用样式 */
export function categoryVisual(category: string): { glyph: string; color: string } {
  const t = SECRET_TEMPLATES.find((t) => t.category === category)
  return t ? { glyph: t.glyph, color: t.color } : { glyph: '◇', color: 'linear-gradient(135deg, #8e8e93, #48484a)' }
}

/** 空白新条目（通用机密模板） */
export function blankSecret(category = '通用机密'): {
  id: null
  title: string
  category: string
  fields: SecretField[]
  notes: string
  favorite: boolean
  updated_at: null
} {
  const t = SECRET_TEMPLATES.find((t) => t.category === category)
  return {
    id: null,
    title: '',
    category,
    fields: t ? t.fields.map((x) => ({ ...x })) : [],
    notes: '',
    favorite: false,
    updated_at: null,
  }
}
