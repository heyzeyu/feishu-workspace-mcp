// Run inside the matching upstream checkout, in a temporary subdirectory.
package main

import (
	"context"
	"encoding/json"
	"github.com/larksuite/cli/cmd"
	"github.com/larksuite/cli/internal/cmdutil"
	"github.com/larksuite/cli/shortcuts"
	"github.com/spf13/cobra"
	"github.com/spf13/pflag"
	"os"
	"strings"
)

type record map[string]any

func main() {
	inv, err := cmd.BootstrapInvocationContext([]string{})
	if err != nil {
		panic(err)
	}
	root := cmd.Build(context.Background(), inv, cmd.WithoutPlugins(), cmd.WithoutStrictMode())
	result := map[string]record{}
	var walk func(*cobra.Command)
	walk = func(c *cobra.Command) {
		if c.Hidden || c.Deprecated != "" {
			return
		}
		for _, sub := range c.Commands() {
			walk(sub)
		}
		if !c.Runnable() || c == root {
			return
		}
		flags := map[string]record{}
		c.LocalFlags().VisitAll(func(f *pflag.Flag) {
			if f.Hidden {
				return
			}
			info := record{"kind": f.Value.Type(), "help": f.Usage}
			if f.DefValue != "" {
				info["default"] = f.DefValue
			}
			if f.Annotations[cobra.BashCompOneRequiredFlag] != nil {
				info["required"] = true
			}
			flags[f.Name] = info
		})
		risk, _ := cmdutil.GetRisk(c)
		n := strings.TrimPrefix(c.CommandPath(), root.Name()+" ")
		result[n] = record{"name": n, "usage": c.UseLine(), "description": c.Short, "risk": risk, "flags": flags}
	}
	walk(root)
	for _, sc := range shortcuts.AllShortcuts() {
		item := result[sc.Service+" "+sc.Command]
		if item == nil {
			continue
		}
		item["identities"] = sc.AuthTypes
		item["scopes"] = record{"common": sc.Scopes, "user": sc.UserScopes, "bot": sc.BotScopes, "conditional": sc.ConditionalScopes, "conditional_user": sc.ConditionalUserScopes, "conditional_bot": sc.ConditionalBotScopes}
		for _, f := range sc.Flags {
			flag := item["flags"].(map[string]record)[f.Name]
			if flag == nil {
				continue
			}
			if f.Required {
				flag["required"] = true
			}
			if len(f.Input) > 0 {
				flag["input"] = f.Input
			}
			if len(f.Enum) > 0 {
				flag["enum"] = f.Enum
			}
		}
	}
	if err := json.NewEncoder(os.Stdout).Encode(result); err != nil {
		panic(err)
	}
}
