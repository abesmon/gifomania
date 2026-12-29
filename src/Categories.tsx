import { Film, Image as Picture, Laugh, LayoutGrid, Sparkles, Sticker } from 'lucide-react'
import { kinds, type MediaKind } from '../shared/media.ts'

export const categories = {
  gif: { plural: 'Гифки', single: 'Гифка', icon: Film },
  meme: { plural: 'Мемы', single: 'Мем', icon: Laugh },
  image: { plural: 'Картинки', single: 'Картинка', icon: Picture },
  sticker: { plural: 'Стикеры', single: 'Стикер', icon: Sticker },
}

type Selection = MediaKind | ''

export function CategoryFilter({ active, choose }: { active: Selection; choose: (kind: Selection) => void }) {
  return <div className="category-filter" role="group" aria-label="Категории">
    <button type="button" aria-pressed={!active} onClick={() => choose('')}>
      <LayoutGrid size={18} />Все
    </button>
    {kinds.map(kind => {
      const { icon: Icon, plural } = categories[kind]
      return <button key={kind} type="button" aria-pressed={active === kind} onClick={() => choose(active === kind ? '' : kind)}>
        <Icon size={19} />{plural}
      </button>
    })}
  </div>
}

export function CategoryPicker({ value, choose, auto = false }: {
  value: Selection; choose: (kind: Selection) => void; auto?: boolean
}) {
  return <div className="field">
    <span>{auto ? 'Сохранить как' : 'Категория'}</span>
    <div className="category-picker" role="group" aria-label="Категория">
      {auto && <button type="button" aria-pressed={!value} onClick={() => choose('')}><Sparkles size={17} />Авто</button>}
      {kinds.map(kind => {
        const { icon: Icon, single } = categories[kind]
        return <button key={kind} type="button" aria-pressed={value === kind} onClick={() => choose(kind)}>
          <Icon size={18} />{single}
        </button>
      })}
    </div>
  </div>
}
