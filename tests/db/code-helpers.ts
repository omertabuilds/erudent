import type { Db } from "./harness";

/** A problem with one version and three tests. `ok` is what its validation report says. */
export async function makeProblem(d: Db, slug: string, ok = true) {
  const r = await d.query<{ id: string }>(
    `insert into code_problems (slug, title, difficulty, topics) values ($1, 'Title', 'easy', '{arrays}') returning id`,
    [slug],
  );
  const id = r.rows[0].id;
  await d.query(
    `insert into code_problem_versions (problem_id, version, statement, reference_solution, validation)
     values ($1, 1, 'Return the sum.', 'def solve(a):\n    return sum(a)\n', $2)`,
    [id, JSON.stringify({ ok })],
  );
  await d.query(
    `insert into code_problem_tests (problem_id, version, ordinal, visibility, kind, args, expected) values
       ($1, 1, 1, 'public', 'example', '[[1,2]]', '3'),
       ($1, 1, 2, 'hidden', 'edge',    '[[]]',    '0'),
       ($1, 1, 3, 'hidden', 'max',     '[[5,5]]', '10')`,
    [id],
  );
  await d.query(`update code_problems set current_version = 1 where id = $1`, [id]);
  return id;
}

