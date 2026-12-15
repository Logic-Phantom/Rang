// 읽기 화면(작업함·기억·설정) 머리: 왼쪽 제목(44px 300), 오른쪽 위 64px 두상 아이콘.
import { FaceStage } from './FaceStage';

export function PageHead({ title, lead }: { title: string; lead?: string }) {
  return (
    <div className="page-head">
      <div>
        <h1 className="rise" style={{ '--i': 0 } as React.CSSProperties}>
          {title}
        </h1>
        {lead && (
          <p className="lead rise" style={{ '--i': 1 } as React.CSSProperties}>
            {lead}
          </p>
        )}
      </div>
      <FaceStage variant="icon" frame={[0, 0.06, 1.15]} />
    </div>
  );
}
