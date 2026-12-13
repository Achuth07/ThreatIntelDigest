import { Link } from 'wouter';
import type { ContentBlock } from '@/lib/static-page-content';

/** The body of the Privacy and Terms pages. The space under a block depends on what follows it. */
export function LegalBlocks({ blocks }: { blocks: ContentBlock[] }) {
  return (
    <>
      {blocks.map((block, index) => {
        const next = blocks[index + 1]?.type;
        if (block.type === 'ul') {
          const space = next === 'h3' ? 'mb-6' : next === 'p' ? 'mb-4' : 'mb-8';
          return (
            <ul key={index} className={`list-disc list-inside text-[#ccc] ${space} space-y-2`}>
              {block.items.map((item) => (
                <li key={item.text}>
                  {item.text}
                  {item.href && <Link href={item.href} className="text-whatcyber-teal hover:underline">{item.linkText}</Link>}
                </li>
              ))}
            </ul>
          );
        }
        if (block.type === 'h2') return <h2 key={index} className="text-2xl font-bold text-white mb-6">{block.text}</h2>;
        if (block.type === 'h3') return <h3 key={index} className="text-xl font-bold text-white mb-4">{block.text}</h3>;
        const space = next === 'h2' ? 'mb-8' : next === 'p' ? 'mb-6' : 'mb-4';
        return <p key={index} className={`text-[#ccc] ${space}`}>{block.text}</p>;
      })}
    </>
  );
}
