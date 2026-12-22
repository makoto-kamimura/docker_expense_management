import { splitUrls } from '@/lib/format';

/** 文章の中の URL を、新しいタブで開くリンクにして表示する (家事の説明など、Markdown でない短い文) */
export default function LinkedText({ children }: { children: string }) {
  return (
    <>
      {splitUrls(children).map((p, i) =>
        p.url ? (
          <a key={i} href={p.url} target="_blank" rel="noopener noreferrer">
            {p.text}
          </a>
        ) : (
          p.text
        ),
      )}
    </>
  );
}
