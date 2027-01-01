import { Parser, type AnyNode } from "acorn";
import { z } from "zod";

const Text = z.string().trim().min(1);

function command(value: AnyNode | null): boolean {
  return value?.type === "Literal" && Text.safeParse(value.value).success;
}

// Inspect a literal task table without loading the module. A zero-argument
// callback returning a constant deliberately suppresses filename arguments.
export function hasStaticTasks(source: string): boolean {
  try {
    const { body } = Parser.parse(source, { ecmaVersion: "latest", sourceType: "module" });
    const [declaration, statement] = body;

    if (
      body.length !== 2 ||
      declaration.type !== "ImportDeclaration" ||
      declaration.source.value !== "lint-staged/config" ||
      declaration.specifiers.length !== 1 ||
      statement.type !== "ExportDefaultDeclaration"
    ) {
      return false;
    }

    const [helper] = declaration.specifiers;
    const call = statement.declaration;

    if (
      helper.type !== "ImportSpecifier" ||
      helper.imported.type !== "Identifier" ||
      helper.imported.name !== "defineConfig" ||
      call.type !== "CallExpression" ||
      call.callee.type !== "Identifier" ||
      call.callee.name !== helper.local.name ||
      call.arguments.length !== 1
    ) {
      return false;
    }

    const [tasks] = call.arguments;
    const patterns = new Set<string>();

    return (
      tasks.type === "ObjectExpression" &&
      tasks.properties.length > 0 &&
      tasks.properties.every((property) => {
        if (
          property.type !== "Property" ||
          property.kind !== "init" ||
          property.computed ||
          property.key.type !== "Literal"
        ) {
          return false;
        }

        const pattern = Text.safeParse(property.key.value).data;

        if (!pattern || pattern === "__proto__" || patterns.has(pattern)) {
          return false;
        }

        patterns.add(pattern);

        const task = property.value;

        if (task.type === "ArrayExpression") {
          return task.elements.length > 0 && task.elements.every(command);
        }

        if (task.type === "ArrowFunctionExpression") {
          return !task.async && task.params.length === 0 && command(task.body);
        }

        return command(task);
      })
    );
  } catch {
    return false;
  }
}
