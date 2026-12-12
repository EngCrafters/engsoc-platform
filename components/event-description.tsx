import { Fragment, type ReactNode } from "react";
import {
  languageOf,
  lineOf,
  parseDescription,
  type DescriptionLanguage,
  type Direction,
  type Line,
  type ListBlock,
  type Piece,
} from "@/lib/events/description";
import { cn } from "@/lib/utils";

/** The language a phrase set apart by direction is in; none for numbers and signs. */
const phraseLanguage = (dir: Direction, pieces: Piece[]) =>
  dir === "rtl" || pieces.some((p) => /[A-Za-z]/.test(p.text))
    ? languageOf(dir)
    : undefined;

function Pieces({ pieces }: { pieces: Piece[] }) {
  return pieces.map((piece, i) => {
    const text: ReactNode = piece.href ? (
      <a
        href={piece.href}
        dir={piece.dir}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="underline underline-offset-2"
      >
        {piece.text}
      </a>
    ) : (
      piece.text
    );
    return piece.bold ? (
      <strong key={i}>{text}</strong>
    ) : (
      <Fragment key={i}>{text}</Fragment>
    );
  });
}

/** One line: its phrases in the other direction are isolated, so punctuation and numbers stay put. */
export function TextLine({ line }: { line: Line }) {
  const runs = line.runs.map((run, i) =>
    run.dir ? (
      <bdi key={i} dir={run.dir} lang={phraseLanguage(run.dir, run.pieces)}>
        <Pieces pieces={run.pieces} />
      </bdi>
    ) : (
      <Fragment key={i}>
        <Pieces pieces={run.pieces} />
      </Fragment>
    )
  );
  return line.dir ? (
    <bdi dir={line.dir} lang={languageOf(line.dir)}>
      {runs}
    </bdi>
  ) : (
    runs
  );
}

/** A title or another short text, in either language, inside text of a direction. */
export function BidiText({
  text,
  around = "ltr",
}: {
  text: string;
  around?: Direction;
}) {
  return <TextLine line={lineOf(text, around)} />;
}

function Lines({ lines }: { lines: Line[] }) {
  return lines.map((line, i) => (
    <Fragment key={i}>
      {i > 0 ? <br /> : null}
      <TextLine line={line} />
    </Fragment>
  ));
}

function List({ list }: { list: ListBlock }) {
  const items = list.items.map((item, i) => (
    <li key={i} value={item.value}>
      <Lines lines={item.lines} />
      {item.nested ? <List list={item.nested} /> : null}
    </li>
  ));
  const attributes = {
    dir: list.dir,
    lang: list.dir && languageOf(list.dir),
  };
  return list.ordered ? (
    <ol
      {...attributes}
      className={cn(
        "grid gap-1.5 ps-6",
        list.arabicDigits ? "[list-style-type:arabic-indic]" : "list-decimal"
      )}
    >
      {items}
    </ol>
  ) : (
    <ul {...attributes} className="grid list-disc gap-1.5 ps-6">
      {items}
    </ul>
  );
}

/**
 * An event's description (ADR 0053): its paragraphs, headings, lists and safe links, in the
 * direction and language it is written in. React renders everything else, HTML included, as text.
 */
export function EventDescription({
  text,
  typedIn = "en",
  className,
}: {
  text: string;
  /** The language of the field the text was typed in. */
  typedIn?: DescriptionLanguage;
  className?: string;
}) {
  const { language, dir, blocks } = parseDescription(text, typedIn);
  return (
    <div
      lang={language}
      dir={dir}
      className={cn(
        "flex flex-col gap-3 leading-relaxed [overflow-wrap:anywhere]",
        className
      )}
    >
      {blocks.map((block, i) => {
        const attributes = {
          dir: block.dir,
          lang: block.dir && languageOf(block.dir),
        };
        return block.kind === "list" ? (
          <List key={i} list={block} />
        ) : block.kind === "heading" ? (
          <h3 key={i} className="pt-2 font-semibold first:pt-0">
            <TextLine line={block.line} />
          </h3>
        ) : (
          <p key={i} {...attributes}>
            <Lines lines={block.lines} />
          </p>
        );
      })}
    </div>
  );
}
