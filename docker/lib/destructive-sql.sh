# shellcheck shell=bash
# Tripwire for destructive migration SQL, sourced by docker/deploy.sh and tested by scripts/ci/destructiveSql.test.ts.
#
#   destructive_sql_hits <migration.sql>   prints each statement that drops a table or column, truncates, deletes,
#                                          or retypes a column; prints nothing for a safe file.
#
# The file is normalised first so layout cannot hide a statement: comments are removed, all whitespace (including
# newlines) collapses to single spaces, and statements are split on ';' and examined one at a time. That catches
#   DROP\n  TABLE x;            (keywords split across lines)
#   DO $$ BEGIN DELETE FROM x; END $$;   and   EXECUTE 'DROP TABLE x'   (inside blocks and function bodies)
# Three spellings are not data loss and are removed before matching, so a migration that merely defines a trigger
# or foreign key does not need --allow-destructive: ON DELETE (FK action), OR DELETE ON (trigger event) and the
# literal 'DELETE' (TG_OP = 'DELETE'). A statement that really deletes still contains DELETE FROM and is flagged.
#
# This is a tripwire, not a proof: SQL assembled from pieces at run time (EXECUTE 'DEL' || 'ETE ...'), UPDATE
# statements that overwrite data and DROP CONSTRAINT are not recognised. Read pending migrations before deploying.
destructive_sql_hits() {
  /usr/bin/perl -0777 -ne '
    s{/\*.*?\*/}{ }gs;                # block comments
    s{(^|\s)--[^\n]*}{$1}gm;          # line comments (a "--" inside a string literal has no space before it)
    s{\bON\s+DELETE\b}{}gi;           # foreign-key action
    s{\bOR\s+DELETE\s+ON\b}{}gi;      # trigger event
    s{\x27DELETE\x27}{}g;             # TG_OP = '"'"'DELETE'"'"'
    s{\s+}{ }g;
    for my $stmt (split /(?<=;)/) {
      $stmt =~ s{^\s+|\s+$}{}g;
      print "$stmt\n" if $stmt =~ /\bDROP\s+(?:TABLE|COLUMN)\b|\bTRUNCATE\b|\bDELETE\b|\bALTER\s+COLUMN\b.*\bTYPE\b/i;
    }
  ' "$1"
}
