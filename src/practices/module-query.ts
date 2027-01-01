import { Parser, type AnyNode } from "acorn";
import { z } from "zod";

const ModulePath = z
  .string()
  .regex(/^[\w@./-]+$/u)
  .refine((path) => !/\bwrangler\b/iu.test(path));

type Value =
  | "loader"
  | "path"
  | "module"
  | "resolve"
  | "createRequire"
  | "manifest"
  | "string"
  | "options";

// Parse only module resolution and package version queries. A string passed
// to node -p is a program, even when the shell treats it as a single word.
export function moduleQuery(source: string): boolean {
  const names = new Map<string, Value>([["require", "loader"]]);

  function value(node: AnyNode, depth = 0): Value | undefined {
    if (depth > 12) {
      return;
    }

    const nested = (child: AnyNode) => value(child, depth + 1);

    if (node.type === "Literal") {
      return ModulePath.safeParse(node.value).success ? "string" : undefined;
    }

    if (node.type === "Identifier") {
      return names.get(node.name);
    }

    if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier") {
      const object = nested(node.object);
      const key = node.property.name;

      if (key === "resolve" && (object === "loader" || object === "path")) {
        return "resolve";
      }

      if (key === "createRequire" && object === "module") {
        return "createRequire";
      }

      if (key === "version" && object === "manifest") {
        return "string";
      }
    }

    if (node.type === "ObjectExpression" && node.properties.length === 1) {
      const [p] = node.properties;

      if (
        p.type === "Property" &&
        p.kind === "init" &&
        !p.computed &&
        p.key.type === "Identifier" &&
        p.key.name === "paths" &&
        p.value.type === "ArrayExpression" &&
        p.value.elements.every((item) => item && nested(item) === "string")
      ) {
        return "options";
      }
    }

    if (node.type !== "CallExpression" || !node.arguments.length || node.optional) {
      return;
    }

    const callee = nested(node.callee);
    const [first] = node.arguments;

    if (callee === "loader" && node.arguments.length === 1 && first.type === "Literal") {
      if (first.value === "node:path") {
        return "path";
      }

      if (first.value === "node:module") {
        return "module";
      }

      if (first.value === "./package.json") {
        return "manifest";
      }
    }

    if (callee === "createRequire" && node.arguments.length === 1 && nested(first) === "string") {
      return "loader";
    }

    if (
      callee === "resolve" &&
      node.arguments.every((arg, i) => {
        const kind = nested(arg);

        return kind === "string" || (i === 1 && kind === "options");
      })
    ) {
      return "string";
    }
  }

  try {
    const { body } = Parser.parse(source, { ecmaVersion: "latest" });
    const result = body.pop();

    for (const declaration of body) {
      if (
        declaration.type !== "VariableDeclaration" ||
        declaration.kind !== "const" ||
        declaration.declarations.length !== 1
      ) {
        return false;
      }

      const [{ id, init }] = declaration.declarations;

      if (!init) {
        return false;
      }

      const kind = value(init);

      if (id.type === "Identifier" && kind === "loader") {
        names.set(id.name, kind);
        continue;
      }

      if (id.type !== "ObjectPattern" || id.properties.length !== 1) {
        return false;
      }

      const [prop] = id.properties;

      if (prop.type !== "Property" || !prop.shorthand || prop.value.type !== "Identifier") {
        return false;
      }

      const { name } = prop.value;

      if (
        (name === "resolve" && kind === "path") ||
        (name === "createRequire" && kind === "module")
      ) {
        names.set(name, name);
      } else {
        return false;
      }
    }

    return (
      result?.type === "ExpressionStatement" &&
      value(result.expression) === "string" &&
      result.expression.type !== "Literal"
    );
  } catch {
    return false;
  }
}
