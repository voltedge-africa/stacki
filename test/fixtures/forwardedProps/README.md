Fixture for props a component hands straight to a component it renders
(no suite reads it since 2026-12-24):
`Section` states its props precisely (unions, an `as const` list, defaults, doc comments), and
the other components pass props to it in every shape the scan follows, with the cases it must
leave alone (a prop typed by its own component, a value made from a prop, a spread of a local
object, a cycle, and a prop passed to two places that disagree).
