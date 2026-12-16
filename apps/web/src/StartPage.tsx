import { Compass } from 'lucide-react'
import { workbenchSections } from './Workbench.tsx'
import './start-page.css'

const tones: Record<string, string> = {
  任务: 'gold',
  作业: 'blue',
  编辑: 'violet',
  知识库: 'green',
  'AMD 文档': 'orange',
  技能: 'cyan',
  回归: 'neutral',
  终端: 'cyan',
}

type Props = {
  mock: boolean
  onSelect: (section: string) => void
}

export function StartPage({ mock, onSelect }: Props) {
  return (
    <div className="start-page">
      <div className="start-mark" aria-hidden="true">
        <Compass />
      </div>
      {mock ? (
        <p className="start-empty">
          模拟环境仅提供只读示例，任务工作台未启用。
        </p>
      ) : (
        <div className="start-list" aria-label="工作台功能">
          {workbenchSections.map(([label, Icon]) => (
            <button
              key={label}
              type="button"
              className="start-item"
              aria-label={label}
              data-tone={tones[label] ?? 'neutral'}
              onClick={() => onSelect(label)}
            >
              <Icon aria-hidden="true" />
              <span>{label}</span>
              {label === '任务' && <kbd>Ctrl+K</kbd>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
