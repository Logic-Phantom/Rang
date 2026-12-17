// 설정·작업함이 함께 쓰는 작은 컨트롤(기존 SettingsPage 에서 옮김, 모양은 그대로).

/** 섹션: 왼쪽 3열 제목, 오른쪽 9열 컨트롤. id 는 /settings#goals 같은 바로가기용 */
export function Section({ title, id, children }: { title: string; id?: string; children: React.ReactNode }) {
  return (
    <section className="set-section" aria-label={title} id={id}>
      <h2 className="set-title">{title}</h2>
      <div className="set-body">{children}</div>
    </section>
  );
}

export function Segmented<V extends string>({ name, value, options, onChange, label }: { name: string; value: V; options: [V, string][]; onChange: (v: V) => void; label?: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <label key={v}>
          <input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} />
          <span>{text}</span>
        </label>
      ))}
    </div>
  );
}
