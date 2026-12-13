import { tr, trf } from '../lib/i18n'

/**
 * סימון "חד-פעמי" לקנייה או לתנועה.
 *
 * תיבת סימון ולא תגית: תגית אפורה שכתוב בה "חד-פעמי" נקראה כאילו האפליקציה קבעה
 * את זה, גם בשורה שאיש לא סימן.
 */
export default function OneTime({
  checked,
  name,
  onChange,
}: {
  checked: boolean
  name: string
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="one-time" title={checked ? tr('לספור שוב בממוצעים') : tr('לא לספור בממוצעים')}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={trf('חד-פעמי: {name}', { name })}
      />
      {tr('חד-פעמי')}
    </label>
  )
}
